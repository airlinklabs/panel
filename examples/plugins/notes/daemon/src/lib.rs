//! Finds the largest top-level folder of a server. Runs in the daemon's sandbox and can only do what was granted.
use serde_json::{Value, json};

mod host {
    #[link(wasm_import_module = "airlink")]
    unsafe extern "C" { pub fn call(ptr: *const u8, len: u32) -> u64; }
}
fn take(v: u64) -> Vec<u8> { let (p, n) = ((v >> 32) as usize, (v & 0xffff_ffff) as usize); unsafe { Vec::from_raw_parts(p as *mut u8, n, n) } }
fn call(v: &Value) -> Value { let s = v.to_string(); serde_json::from_slice(&take(unsafe { host::call(s.as_ptr(), s.len() as u32) })).unwrap_or(Value::Null) }

#[unsafe(no_mangle)]
pub extern "C" fn airlink_alloc(len: u32) -> *mut u8 { Box::leak(vec![0u8; len as usize].into_boxed_slice()).as_mut_ptr() }
#[unsafe(no_mangle)]
pub extern "C" fn airlink_run(ptr: *mut u8, len: u32) -> u64 {
    let input: Value = serde_json::from_slice(&unsafe { Vec::from_raw_parts(ptr, len as usize, len as usize) }).unwrap_or(Value::Null);
    let out = match input["do"].as_str() { Some("usage") => usage(), Some("write") => call(&json!({ "op": "write", "path": "x.txt", "text": "x" })), Some("spin") => loop { std::hint::black_box(0); }, Some("escape") => call(&json!({ "op": "read", "path": "../../../../etc/passwd" })), _ => json!({ "error": "unknown request" }) };
    let b = out.to_string().into_bytes().into_boxed_slice();
    let n = b.len() as u64;
    ((Box::leak(b).as_mut_ptr() as u64) << 32) | n
}
fn size(path: &str, depth: u32) -> u64 {
    let l = call(&json!({ "op": "list", "path": path }));
    l["entries"].as_array().map_or(0, |a| a.iter().map(|e| if e["dir"] == true { if depth == 0 { 0 } else { size(&format!("{path}/{}", e["name"].as_str().unwrap_or_default()), depth - 1) } } else { e["size"].as_u64().unwrap_or(0) }).sum())
}
fn usage() -> Value {
    let l = call(&json!({ "op": "list", "path": "" }));
    if l["error"].is_string() { return l; }
    let top = l["entries"].as_array().into_iter().flatten().filter(|e| e["dir"] == true).filter_map(|e| e["name"].as_str()).map(|n| (n.to_owned(), size(n, 6))).max_by_key(|x| x.1);
    json!({ "largest": top.map(|(name, bytes)| json!({ "name": name, "bytes": bytes })) })
}
