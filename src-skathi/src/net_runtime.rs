//! The host's own tokio runtime, made on first use: everything that waits on a network or on
//! another process (casting, torrents, the catalog, ffmpeg jobs) runs on it.
use std::future::Future;
use std::sync::OnceLock;

pub use tokio::task::JoinHandle;

fn runtime() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("fp-net")
            .enable_all()
            .build()
            .expect("tokio runtime")
    })
}

pub fn spawn<F>(task: F) -> JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    runtime().spawn(task)
}

/// Makes something that needs the runtime's reactor (a listener taken from the standard library) inside
/// the runtime's context, from any thread, so a failure to register it is the caller's to see.
pub fn within<R>(make: impl FnOnce() -> R) -> R {
    let _entered = runtime().enter();
    make()
}

/// Work that blocks (an ffmpeg run, a walk of the cache) on tokio's blocking pool, awaited from a task.
pub fn spawn_blocking<F, R>(work: F) -> JoinHandle<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    runtime().spawn_blocking(work)
}

/// Run a future to its end from a thread that is not one of the runtime's own: the quit path, which
/// has to say goodbye to a television before the process goes, and the tests.
pub fn block_on<F: Future>(task: F) -> F::Output {
    runtime().block_on(task)
}
