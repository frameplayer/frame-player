//! The torrent session a share runs in: its own, beside the one the player opens magnets with.
//!
//! Apart from it because every switch is the other way round. It uploads (the player's does not
//! unless asked), it has no DHT, no trackers and no local discovery, and it listens on 127.0.0.1:
//! its peers are the ends of `bridge.rs`.

use std::{
    fs::File,
    net::{Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::{bail, Context, Result};
use librqbit::{
    storage::{BoxStorageFactory, StorageFactory, StorageFactoryExt, TorrentStorage},
    AddTorrent, AddTorrentOptions, AddTorrentResponse, ListenerMode, ListenerOptions, ManagedTorrent, ManagedTorrentShared, Session,
    SessionOptions, SessionPersistenceConfig, TorrentMetadata,
};

use crate::metainfo::{self, read_at, Made, Shared, Stamp};

pub type Film = Arc<ManagedTorrent>;

pub struct Engine {
    session: Arc<Session>,
    state: PathBuf,
    pub port: u16,
}

impl Engine {
    /// `state`: an empty folder of this share's own, for what the engine remembers.
    pub async fn start(state: &Path) -> Result<Self> {
        std::fs::create_dir_all(state)?;
        let session = Session::new_with_opts(
            state.into(),
            SessionOptions {
                dht: None,
                disable_trackers: true,
                disable_local_service_discovery: true,
                disable_upload: false,
                // For `offer`: the record of which pieces are held is what spares a second hashing.
                fastresume: true,
                persistence: Some(SessionPersistenceConfig::Json { folder: Some(state.into()) }),
                listen: Some(ListenerOptions {
                    mode: ListenerMode::TcpOnly,
                    listen_addr: (Ipv4Addr::LOCALHOST, 0).into(),
                    ipv4_only: true,
                    ..Default::default()
                }),
                ipv4_only: true,
                ..Default::default()
            },
        )
        .await?;
        let port = session.listen_addr().context("the engine has no listener")?.port();
        Ok(Self { session, state: state.into(), port })
    }

    /// Give out the file where it lies. It is opened for reading only, and nothing the engine does
    /// can write to it, shorten it or delete it (`ReadOnly`).
    pub async fn offer(&self, path: &Path, made: Made) -> Result<Film> {
        let shared = metainfo::read(&made.metainfo)?;
        // All pieces held: they were hashed a moment ago, and the engine would read the whole film
        // again to learn it. It checks only a few of them, so the file's stamp is what is trusted, here
        // and at every read.
        let mut held = vec![0xffu8; shared.pieces.div_ceil(8)];
        if shared.pieces % 8 != 0 {
            *held.last_mut().expect("a film has a piece") = 0xffu8 << (8 - shared.pieces % 8);
        }
        std::fs::write(self.state.join(format!("{}.bitv", shared.info_hash)), held)?;
        let film = self.add(made.metainfo, path.parent().unwrap_or(path), Box::new(ReadOnlyFactory(path.into(), made.stamp))).await?;
        if !film.stats().finished {
            bail!("the engine does not take the film for a whole one");
        }
        Ok(film)
    }

    /// Receive another member's film into `folder`.
    pub async fn receive(&self, metainfo: Vec<u8>, folder: &Path, size: Option<u64>) -> Result<(Film, Shared)> {
        let shared = metainfo::read(&metainfo)?;
        if size.is_some_and(|s| s != shared.size) {
            bail!("this is not the film that was offered");
        }
        std::fs::create_dir_all(folder)?;
        // The name is the sender's choice, so it must not be the name of something that is here: the
        // engine cuts a file it finds to the film's length before a single piece has come.
        let file = folder.join(&shared.name);
        File::create_new(&file).with_context(|| format!("{} is already in that folder", shared.name))?;
        let added = self.add(metainfo, folder, librqbit::storage::filesystem::FilesystemStorageFactory::default().boxed()).await;
        // A name taken for nothing would refuse the next try. Anything the engine wrote stays.
        if added.is_err() && file.metadata().is_ok_and(|m| m.len() == 0) {
            let _ = std::fs::remove_file(&file);
        }
        Ok((added?, shared))
    }

    async fn add(&self, metainfo: Vec<u8>, folder: &Path, storage: BoxStorageFactory) -> Result<Film> {
        let options = AddTorrentOptions {
            overwrite: true,
            output_folder: Some(folder.to_str().context("the folder's name is not text")?.into()),
            storage_factory: Some(storage),
            ..Default::default()
        };
        let film = match self.session.add_torrent(AddTorrent::from_bytes(metainfo), Some(options)).await? {
            AddTorrentResponse::Added(_, film) | AddTorrentResponse::AlreadyManaged(_, film) => film,
            AddTorrentResponse::ListOnly(_) => bail!("the engine only listed the film"),
        };
        film.wait_until_initialized().await?;
        Ok(film)
    }

    pub async fn stop(&self) {
        self.session.stop().await;
    }
}

/// Let the engine dial the member behind this end of a bridge.
pub fn add_peer(film: &Film, at: SocketAddr) -> Result<()> {
    film.live().context("the film is not running")?.add_peer_if_not_seen(at)?;
    Ok(())
}

#[derive(Clone)]
struct ReadOnlyFactory(PathBuf, Stamp);

impl StorageFactory for ReadOnlyFactory {
    // Boxed here: `StorageFactoryExt::boxed` would answer `is_type_id` in this factory's place.
    type Storage = Box<dyn TorrentStorage>;
    fn create(&self, _: &ManagedTorrentShared, _: &TorrentMetadata) -> Result<Self::Storage> {
        Ok(Box::new(ReadOnly::open(&self.0, self.1)?))
    }
    /// The store that holds the record of pieces refuses a torrent on any storage but its own file
    /// one. What it would restore from that is never asked for: the folder is this share's and goes
    /// with it.
    fn is_type_id(&self, id: std::any::TypeId) -> bool {
        id == std::any::TypeId::of::<librqbit::storage::filesystem::FilesystemStorageFactory>()
    }
    fn clone_box(&self) -> BoxStorageFactory {
        Box::new(self.clone())
    }
}

struct ReadOnly {
    file: File,
    stamp: Stamp,
}

impl ReadOnly {
    fn open(path: &Path, stamp: Stamp) -> Result<Self> {
        let it = Self { file: File::open(path).context("the shared file cannot be opened")?, stamp };
        it.unchanged()?;
        Ok(it)
    }
    fn unchanged(&self) -> Result<()> {
        if Stamp::of(&self.file.metadata()?)? != self.stamp {
            bail!("the shared file was changed");
        }
        Ok(())
    }
}

impl TorrentStorage for ReadOnly {
    fn init(&mut self, _: &ManagedTorrentShared, _: &TorrentMetadata) -> Result<()> {
        Ok(())
    }
    fn pread_exact(&self, _: usize, offset: u64, buf: &mut [u8]) -> Result<()> {
        self.unchanged()?;
        Ok(read_at(&self.file, offset, buf)?)
    }
    fn pwrite_all(&self, _: usize, _: u64, _: &[u8]) -> Result<()> {
        bail!("the shared file is never written to")
    }
    fn remove_file(&self, _: usize, _: &Path) -> Result<()> {
        bail!("the shared file is never deleted")
    }
    fn remove_directory_if_empty(&self, _: &Path) -> Result<()> {
        Ok(())
    }
    fn ensure_file_length(&self, _: usize, _: u64) -> Result<()> {
        Ok(())
    }
    fn take(&self) -> Result<Box<dyn TorrentStorage>> {
        Ok(Box::new(Self { file: self.file.try_clone()?, stamp: self.stamp }))
    }
}
