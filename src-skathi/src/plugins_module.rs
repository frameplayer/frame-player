//! `native:plugins`: what the page asks of the host about plugins (`plugins/`), on both platforms.
//!
//! What only reads or writes the plugins folder is a `#[task]`: a moment of the disk on one of
//! Skathi's workers. What waits on a network (a plugin's request) or may wait on the system (its
//! secrets: a keychain can put a prompt on screen; removing a plugin removes them) takes a number
//! and is answered by the `done` event, `{id, ok, value | error}`, as `native:subtitles` answers.
//!
//! Every function names the plugin it is for, and the host decides from its own record whether
//! that plugin may have it (`plugins::Store`): the page is the plugin's go-between, never its
//! authority.
use std::path::Path;
use std::sync::OnceLock;

use serde::Serialize;
use serde_json::{json, Value};

use crate::plugins::{self, net, Store};

static UI: OnceLock<skathi::Handle> = OnceLock::new();

/// The running app's handle, from `setup` on both platforms: what events are sent with.
pub fn attach(ui: skathi::Handle) {
    let _ = UI.set(ui);
}

fn answer_of<T: Serialize>(id: f64, result: Result<T, String>) -> Value {
    match result {
        Ok(value) => json!({ "id": id, "ok": true, "value": serde_json::to_value(value).unwrap_or(Value::Null) }),
        Err(error) => json!({ "id": id, "ok": false, "error": error }),
    }
}

fn answer<T: Serialize>(id: f64, result: Result<T, String>) {
    if let Some(ui) = UI.get() {
        let _ = ui.emit_to("plugins", "done", &answer_of(id, result));
    }
}

/// Work that may block, on the blocking pool, answered with the `done` event. A panic is an answer.
fn blocking<T, F>(id: f64, work: F)
where
    T: Serialize + Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    crate::net_runtime::spawn(async move {
        let result = crate::net_runtime::spawn_blocking(work).await.unwrap_or_else(|e| Err(format!("internal error: {e}")));
        answer(id, result);
    });
}

fn value<T: Serialize>(of: T) -> Value {
    serde_json::to_value(of).unwrap_or(Value::Null)
}

#[derive(Default)]
pub struct PluginsModule;

#[skathi::module(events(done = Value))]
impl PluginsModule {
    /// Every folder of the plugins folder, as `plugins::Info`.
    #[task]
    pub fn plugins_list(&self) -> Value {
        value(Store::of_app().list())
    }

    /// The package at `path` (a `.fpplugin` file or a folder), looked at and not installed:
    /// `{plugin, installed}`.
    #[task]
    pub fn plugins_inspect(&self, path: String) -> Result<Value, String> {
        Store::of_app().inspect(Path::new(&path)).map(value)
    }

    /// Installs the package at `path` if it is still the one inspected (`hash`).
    #[task]
    pub fn plugins_install(&self, path: String, hash: String) -> Result<Value, String> {
        Store::of_app().install(Path::new(&path), &hash).map(value)
    }

    /// Switches a plugin on (approving the files `hash` names) or off.
    #[task]
    pub fn plugins_set_enabled(&self, id: String, on: bool, hash: String) -> Result<Value, String> {
        Store::of_app().set_enabled(&id, on, &hash).map(value)
    }

    /// Removes a plugin with its store, its secrets and its grants.
    pub fn plugins_remove(&self, job: f64, id: String) {
        blocking(job, move || Store::of_app().remove(&id));
    }

    /// The code of a plugin that is on: `{main, locales, hash}`.
    #[task]
    pub fn plugins_source(&self, id: String) -> Result<Value, String> {
        Store::of_app().source(&id).map(value)
    }

    /// One request of a plugin's, `{url, method, headers, body, timeoutMs}`; answers
    /// `{status, url, headers, body}`.
    pub fn plugins_fetch(&self, job: f64, id: String, request: Value) {
        crate::net_runtime::spawn(async move {
            let work = async move {
                let access = Store::of_app().access(&id)?;
                let request: net::Request = serde_json::from_value(request).map_err(|e| format!("request: {e}"))?;
                net::fetch(access, request).await
            };
            // A task of its own, so that a panic is an answer rather than a promise waited on forever.
            let result = crate::net_runtime::spawn(work).await.unwrap_or_else(|e| Err(format!("internal error: {e}")));
            answer(job, result);
        });
    }

    /// Grants a plugin an address the viewer agreed to; the addresses it has afterwards.
    #[task]
    pub fn plugins_grant_origin(&self, id: String, address: String) -> Result<Vec<String>, String> {
        Store::of_app().grant_origin(&id, &address)
    }

    #[task]
    pub fn plugins_revoke_origin(&self, id: String, origin: String) -> Result<Vec<String>, String> {
        Store::of_app().revoke_origin(&id, &origin)
    }

    /// What the plugin stored, as the JSON text it wrote; null for nothing yet.
    #[task]
    pub fn plugins_storage_read(&self, id: String) -> Result<Option<String>, String> {
        Store::of_app().storage_read(&id)
    }

    #[task]
    pub fn plugins_storage_write(&self, id: String, text: String) -> Result<(), String> {
        Store::of_app().storage_write(&id, &text)
    }

    /// A secret of the plugin's in the system's store. `op`: `get` (answers the secret or null),
    /// `set` (with `value`), `delete`.
    pub fn plugins_secret(&self, job: f64, id: String, op: String, key: String, value: Option<String>) {
        blocking(job, move || {
            let store = Store::of_app();
            match op.as_str() {
                "get" => store.secret_get(&id, &key),
                "set" => store.secret_set(&id, &key, value.as_deref().unwrap_or("")).map(|()| None),
                "delete" => store.secret_delete(&id, &key).map(|()| None),
                other => Err(format!("not a secret operation: {other}")),
            }
        });
    }

    /// What this build decodes: `{video, audio, subtitle}`, FFmpeg's codec names.
    #[task]
    pub fn plugins_capabilities(&self) -> Value {
        value(plugins::capabilities())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_a_value_or_the_failures_words() {
        assert_eq!(answer_of(3.0, Ok(json!({ "status": 200 }))), json!({ "id": 3.0, "ok": true, "value": { "status": 200 } }));
        assert_eq!(answer_of::<()>(4.0, Err("not on".into())), json!({ "id": 4.0, "ok": false, "error": "not on" }));
        assert_eq!(answer_of(5.0, Ok(None::<String>)), json!({ "id": 5.0, "ok": true, "value": null }));
    }
}
