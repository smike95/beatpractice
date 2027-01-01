//! Plugins of the stem separation: one file per neural network (`.bpplugin`), unpacked into a folder of the user.
//!
//! Format: "BPPLUG1\n", the length of the manifest (u32, little endian), the manifest (JSON), then the bytes of the
//! files in the order of the manifest. A plugin holds data only (model files), never code.

use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};

const MAGIC: &[u8; 8] = b"BPPLUG1\n";

/// The engines the core knows: plugin id, number in the core, the file names it may bring.
const ENGINES: [(&str, i32, &[&str]); 2] = [
    ("demucs", 0, &["htdemucs_6s_fp16weights.onnx", "htdemucs_6s.onnx", "htdemucs_fp16weights.onnx", "htdemucs.onnx"]),
    ("spleeter", 1, &["spleeter_5stems_fp16.onnx"]),
];

#[derive(Serialize, Deserialize)]
struct Entry {
    name: String,
    size: u64,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    id: String,
    name: String,
    version: String,
    files: Vec<Entry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plugin {
    id: String,
    engine: i32,
    name: String,
    version: String,
    size: u64,
}

fn engine(id: &str) -> Option<(i32, &'static [&'static str])> {
    ENGINES.iter().find(|e| e.0 == id).map(|e| (e.1, e.2))
}

/// The plugin installed in `root/<id>`, if all its files are whole.
fn read_installed(root: &Path, id: &str) -> Option<Plugin> {
    let (number, _) = engine(id)?;
    let dir = root.join(id);
    let m: Manifest = serde_json::from_slice(&fs::read(dir.join("manifest.json")).ok()?).ok()?;
    let whole = m.id == id && m.files.iter().all(|f| fs::metadata(dir.join(&f.name)).map_or(false, |x| x.len() == f.size));
    whole.then(|| Plugin { id: m.id, engine: number, name: m.name, version: m.version, size: m.files.iter().map(|f| f.size).sum() })
}

pub fn list(root: &Path) -> Vec<Plugin> {
    ENGINES.iter().filter_map(|e| read_installed(root, e.0)).collect()
}

/// For the core: the folder of every engine, "" when its plugin is not installed.
pub fn dirs(root: &Path) -> Vec<(i32, PathBuf, bool)> {
    ENGINES.iter().map(|e| (e.1, root.join(e.0), read_installed(root, e.0).is_some())).collect()
}

fn header(r: &mut impl Read) -> Result<Manifest, String> {
    let bad = || "plugin: not a BeatPractice plugin file".to_string();
    let mut magic = [0u8; 8];
    let mut len = [0u8; 4];
    r.read_exact(&mut magic).map_err(|_| bad())?;
    r.read_exact(&mut len).map_err(|_| bad())?;
    let len = u32::from_le_bytes(len) as usize;
    if &magic != MAGIC || len > 64 * 1024 {
        return Err(bad());
    }
    let mut json = vec![0u8; len];
    r.read_exact(&mut json).map_err(|_| bad())?;
    let m: Manifest = serde_json::from_slice(&json).map_err(|_| bad())?;
    // only known names: a file can never be written outside the folder of the plugin
    let (_, names) = engine(&m.id).ok_or_else(|| "plugin: unknown engine, update the app".to_string())?;
    if m.files.is_empty() || !m.files.iter().all(|f| names.contains(&f.name.as_str())) {
        return Err(bad());
    }
    Ok(m)
}

/// The id of the plugin in this file (the header only).
pub fn peek(file: &Path) -> Result<String, String> {
    let f = File::open(file).map_err(|e| e.to_string())?;
    header(&mut BufReader::new(f)).map(|m| m.id)
}

/// Unpacks into a temporary folder first: a broken file leaves the installed plugin as it was.
pub fn install(root: &Path, file: &Path) -> Result<(), String> {
    let err = |e: io::Error| e.to_string();
    let mut r = BufReader::new(File::open(file).map_err(err)?);
    let m = header(&mut r)?;
    let tmp = root.join(format!(".new-{}", m.id));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(err)?;
    let unpack = |r: &mut BufReader<File>| -> Result<(), String> {
        for e in &m.files {
            let mut out = File::create(tmp.join(&e.name)).map_err(err)?;
            if io::copy(&mut r.by_ref().take(e.size), &mut out).map_err(err)? != e.size {
                return Err("plugin: the file is incomplete".into());
            }
        }
        fs::write(tmp.join("manifest.json"), serde_json::to_vec(&m).map_err(|e| e.to_string())?).map_err(err)
    };
    if let Err(e) = unpack(&mut r) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(e);
    }
    let dir = root.join(&m.id);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(err)?;
    }
    fs::rename(&tmp, &dir).map_err(err)
}

pub fn remove(root: &Path, id: &str) -> Result<(), String> {
    engine(id).ok_or_else(|| "plugin: unknown engine".to_string())?;
    fs::remove_dir_all(root.join(id)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack(path: &Path, id: &str, name: &str, body: &[u8], claimed: usize) {
        let m = format!(r#"{{"id":"{id}","name":"x","version":"1","files":[{{"name":"{name}","size":{claimed}}}]}}"#);
        let mut b = MAGIC.to_vec();
        b.extend((m.len() as u32).to_le_bytes());
        b.extend(m.as_bytes());
        b.extend(body);
        fs::write(path, b).unwrap();
    }

    #[test]
    fn install_list_remove_and_refusals() {
        let t = std::env::temp_dir().join(format!("bp-plugins-{}", std::process::id()));
        fs::create_dir_all(&t).unwrap();
        let (root, file) = (t.join("root"), t.join("p.bpplugin"));
        pack(&file, "spleeter", "spleeter_5stems_fp16.onnx", b"model", 5);
        install(&root, &file).unwrap();
        assert_eq!(list(&root).len(), 1);
        pack(&file, "spleeter", "spleeter_5stems_fp16.onnx", b"mo", 5);   // cut short: the old one stays
        assert!(install(&root, &file).is_err());
        assert_eq!(list(&root).len(), 1);
        pack(&file, "spleeter", "../evil", b"x", 1);
        assert!(install(&root, &file).is_err());
        remove(&root, "spleeter").unwrap();
        assert!(list(&root).is_empty());
        assert!(remove(&root, "..").is_err());
        fs::remove_dir_all(&t).unwrap();
    }
}
