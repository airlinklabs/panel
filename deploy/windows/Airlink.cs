// Opens files of a server in the editor of this computer, and the console in a terminal window.
// The setup compiles this file with the compiler that is part of Windows, so there is no program to download.
// It only talks to panels that were set up on this computer, and never starts a downloaded file: files always go to an editor.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

static class Airlink {
  // Raise this with every change, so the panel can tell that a computer has an older one.
  const int Version = 2;
  static readonly string Home = Environment.GetEnvironmentVariable("AIRLINK_HOME") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Airlink");
  static readonly bool Quiet = Environment.GetEnvironmentVariable("AIRLINK_QUIET") == "1";
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 64 << 20 };
  const string Update = "There is a newer version of this program. In the panel, choose More, then Install the PC program again.";
  static string panel, key;
  static X509Certificate2 authority;
  static NotifyIcon tray;

  [STAThread]
  static int Main(string[] args) {
    try {
      ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
      ServicePointManager.ServerCertificateValidationCallback = Trusted;
      if (args.Length == 2 && args[0] == "--console") { Panel(args[1]); return RunConsole(); }
      Match m = args.Length == 1 ? Regex.Match(args[0], @"^airlink://([A-Za-z0-9.\-]+(?::\d{1,5})?)/([A-Za-z0-9_\-]{20,100})/?$") : Match.Empty;
      if (!m.Success) throw new Exception("Open files and consoles from the panel in your browser.");
      Panel(m.Groups[1].Value);
      var job = Read(Call("POST", "/desktop/open", Json.Serialize(new Dictionary<string, object> { { "ticket", m.Groups[2].Value }, { "version", Version } })));
      object outdated;
      bool old = job.TryGetValue("outdated", out outdated) && (bool)outdated;
      key = (string)job["key"];
      if ((string)job["kind"] == "console") {
        var p = new ProcessStartInfo(Path.Combine(Home, "airlink-console.exe"), "--console " + m.Groups[1].Value) { UseShellExecute = false };
        p.EnvironmentVariables["AIRLINK_KEY"] = key;
        p.EnvironmentVariables["AIRLINK_SERVER"] = (string)job["serverId"];
        p.EnvironmentVariables["AIRLINK_NAME"] = (string)job["serverName"];
        p.EnvironmentVariables["AIRLINK_OLD"] = old ? "1" : "0";
        p.EnvironmentVariables["AIRLINK_SEND"] = (bool)job["write"] ? "1" : "0";
        Process.Start(p);
        return 0;
      }
      if (old) Say(Update, false);
      return Edit((string)job["serverId"], (string)job["serverName"], (string)job["path"], (bool)job["write"]);
    } catch (Exception e) {
      Say(Reason(e), true);
      return 1;
    }
  }

  // ── Panel ──
  static void Panel(string host) {
    string f = Path.Combine(Home, "panels", host.Replace(':', '_') + ".json");
    if (!Regex.IsMatch(host, @"^[A-Za-z0-9.\-]+(:\d{1,5})?$") || !File.Exists(f)) throw new Exception("The panel " + host + " is not set up on this computer. Run the setup from its file manager first.");
    var p = Read(File.ReadAllText(f));
    panel = (string)p["url"];
    object ca;
    if (p.TryGetValue("ca", out ca) && !string.IsNullOrEmpty((string)ca))
      authority = new X509Certificate2(Convert.FromBase64String(Regex.Replace((string)ca, @"-----[^-]+-----|\s", "")));
  }
  // A panel with its own certificate authority is trusted through the certificate that came with the setup.
  static bool Trusted(object s, X509Certificate cert, X509Chain chain, SslPolicyErrors errors) {
    if (errors == SslPolicyErrors.None) return true;
    if (authority == null || cert == null) return false;
    using (var c = new X509Chain()) {
      c.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
      c.ChainPolicy.VerificationFlags = X509VerificationFlags.AllowUnknownCertificateAuthority;
      c.ChainPolicy.ExtraStore.Add(authority);
      if (chain != null) foreach (var e in chain.ChainElements) c.ChainPolicy.ExtraStore.Add(e.Certificate);
      if (!c.Build(new X509Certificate2(cert))) return false;
      return c.ChainElements[c.ChainElements.Count - 1].Certificate.Thumbprint == authority.Thumbprint;
    }
  }
  static Dictionary<string, object> Read(string s) { return Json.Deserialize<Dictionary<string, object>>(s); }
  static HttpWebRequest Request(string method, string path) {
    var r = (HttpWebRequest)WebRequest.Create(panel + "/api/v1" + path);
    r.Method = method;
    r.UserAgent = "airlink-desktop";
    r.Timeout = 60000;
    r.AllowAutoRedirect = false;
    if (key != null) r.Headers["Authorization"] = "Bearer " + key;
    return r;
  }
  static byte[] Send(HttpWebRequest r, byte[] body, string type, out string etag) {
    if (body != null) {
      r.ContentType = type;
      r.ContentLength = body.Length;
      using (var s = r.GetRequestStream()) s.Write(body, 0, body.Length);
    }
    using (var a = (HttpWebResponse)r.GetResponse())
    using (var s = a.GetResponseStream())
    using (var m = new MemoryStream()) {
      etag = a.Headers["ETag"];
      s.CopyTo(m);
      return m.ToArray();
    }
  }
  static string Call(string method, string path, string json) {
    string etag;
    return Encoding.UTF8.GetString(Send(Request(method, path), Encoding.UTF8.GetBytes(json), "application/json", out etag));
  }
  static int Status(Exception e) {
    var w = e as WebException;
    var a = w == null ? null : w.Response as HttpWebResponse;
    return a == null ? 0 : (int)a.StatusCode;
  }
  static string Reason(Exception e) {
    switch (Status(e)) {
      case 401: return "This link is used up or too old. Open it again from the panel.";
      case 403: return "You have no right to do this on the server.";
      case 404: return "This is not there anymore.";
      case 413: return "The file is too large.";
      default: return e.Message;
    }
  }

  // ── Files ──
  static int Edit(string server, string name, string path, bool write) {
    string at = "/servers/" + Uri.EscapeDataString(server) + "/files/content?path=" + Uri.EscapeDataString(path), etag;
    byte[] was = Send(Request("GET", at), null, null, out etag);
    string file = path.Substring(path.LastIndexOf('/') + 1);
    string safe = Regex.Replace(file, @"[^A-Za-z0-9._\- ]", "_").Trim(' ', '.');
    if (safe == "" || Regex.IsMatch(safe, @"^(con|prn|aux|nul|com\d|lpt\d)(\.|$)", RegexOptions.IgnoreCase)) safe = "file-" + safe + ".txt";
    string dir = Path.Combine(Home, "files", Guid.NewGuid().ToString("N").Substring(0, 12));
    Directory.CreateDirectory(dir);
    string local = Path.Combine(dir, safe);
    File.WriteAllBytes(local, was);
    if (!write) File.SetAttributes(local, FileAttributes.ReadOnly);
    bool waits;
    var started = DateTime.UtcNow;
    var editor = Start(local, out waits);
    var stop = new ManualResetEvent(false);
    var work = new Thread(() => {
      var last = DateTime.UtcNow;
      while (true) {
        bool end = stop.WaitOne(700);
        try {
          byte[] now = write ? Get(local) : null;
          if (now != null && !Same(now, was)) {
            etag = Save(at, now, etag, file);
            was = now;
            last = DateTime.UtcNow;
          }
        } catch (Exception e) { was = Get(local) ?? was; Say(file + " was not saved. " + Reason(e), true); }
        // Some editors hand the file to a window that is already open and end at once. Then the file is watched for a day.
        if (end || (waits && editor.HasExited && DateTime.UtcNow - started > TimeSpan.FromSeconds(Quiet ? 1 : 8)) || DateTime.UtcNow - last > TimeSpan.FromHours(12)) break;
        if (waits && editor.HasExited) waits = false;
      }
      try { File.SetAttributes(local, FileAttributes.Normal); Directory.Delete(dir, true); } catch (Exception) { }
      if (!Quiet) Application.Exit();
    });
    if (Quiet) { work.Start(); work.Join(); return 0; }
    tray = new NotifyIcon { Icon = SystemIcons.Application, Text = Cut(file + " · " + name, 60), Visible = true };
    var menu = new ContextMenuStrip();
    menu.Items.Add("Open " + file + " again", null, (a, b) => { bool w; Start(local, out w); });
    menu.Items.Add("Stop syncing " + file, null, (a, b) => stop.Set());
    tray.ContextMenuStrip = menu;
    work.IsBackground = true;
    work.Start();
    Application.Run();
    tray.Visible = false;
    return 0;
  }
  static string Save(string at, byte[] data, string etag, string file) {
    string next;
    try {
      var r = Request("PUT", at);
      if (etag != null) r.Headers["If-Match"] = etag;
      Send(r, data, "application/octet-stream", out next);
    } catch (WebException e) {
      if (Status(e) != 412 && Status(e) != 409) throw;
      if (Quiet || MessageBox.Show(file + " was changed on the server in the meantime. Replace it with your version?", "Airlink", MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) throw new Exception("It was changed on the server in the meantime.");
      Send(Request("PUT", at), data, "application/octet-stream", out next);
    }
    Say(file + " is saved on the server.", false);
    return next;
  }
  static byte[] Get(string f) {
    try {
      using (var s = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
      using (var m = new MemoryStream()) { s.CopyTo(m); return m.ToArray(); }
    } catch (IOException) { return null; }
  }
  static bool Same(byte[] a, byte[] b) {
    if (a.Length != b.Length) return false;
    for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
    return true;
  }
  static Process Start(string file, out bool waits) {
    waits = true;
    string own = Path.Combine(Home, "editor.txt");
    string exe = File.Exists(own) ? File.ReadAllText(own).Trim().Trim('"') : "";
    string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), programs = Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
    if (exe == "" || !File.Exists(exe)) {
      exe = "notepad.exe";
      foreach (string f in new[] { local + @"\Programs\Microsoft VS Code\bin\code.cmd", programs + @"\Microsoft VS Code\bin\code.cmd", programs + @"\Notepad++\notepad++.exe", programs + @"\Sublime Text\sublime_text.exe" })
        if (File.Exists(f)) { exe = f; break; }
    }
    string low = Path.GetFileName(exe).ToLowerInvariant(), quoted = "\"" + file + "\"";
    if (low == "code.cmd") return Process.Start(new ProcessStartInfo("cmd.exe", "/d /s /c \"\"" + exe + "\" --wait " + quoted + "\"") { UseShellExecute = false, CreateNoWindow = true });
    return Process.Start(new ProcessStartInfo(exe, (low == "notepad++.exe" ? "-multiInst -nosession " : low == "sublime_text.exe" ? "--wait " : "") + quoted) { UseShellExecute = false });
  }
  static string Cut(string s, int n) { return s.Length > n ? s.Substring(0, n) : s; }
  static void Say(string text, bool bad) {
    if (Quiet) Console.Error.WriteLine((bad ? "! " : "") + text);
    else if (tray != null) tray.ShowBalloonTip(3000, "Airlink", text, bad ? ToolTipIcon.Warning : ToolTipIcon.Info);
    else MessageBox.Show(text, "Airlink", MessageBoxButtons.OK, bad ? MessageBoxIcon.Warning : MessageBoxIcon.Information);
  }

  // ── Console ──
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h, out uint mode);
  [DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr h, uint mode);
  static ClientWebSocket socket;
  static readonly SemaphoreSlim sending = new SemaphoreSlim(1);
  static int RunConsole() {
    key = Environment.GetEnvironmentVariable("AIRLINK_KEY");
    string server = Environment.GetEnvironmentVariable("AIRLINK_SERVER"), name = Environment.GetEnvironmentVariable("AIRLINK_NAME");
    bool send = Environment.GetEnvironmentVariable("AIRLINK_SEND") == "1";
    Console.OutputEncoding = new UTF8Encoding(false);
    if (Environment.OSVersion.Platform == PlatformID.Win32NT) {
      Console.InputEncoding = Encoding.Unicode;
      IntPtr h = GetStdHandle(-11);
      uint mode;
      if (GetConsoleMode(h, out mode)) SetConsoleMode(h, mode | 4);
      Console.Title = Plain(name);
    }
    if (Environment.GetEnvironmentVariable("AIRLINK_OLD") == "1") Print("\x1b[93m" + Update + "\x1b[0m");
    var t = new Thread(() => Listen(server).Wait()) { IsBackground = true };
    t.Start();
    if (!send) { t.Join(); return 0; }
    string line;
    while ((line = Console.IsInputRedirected ? Console.ReadLine() : Type()) != null) {
      if (line.Trim() == "") continue;
      // The server repeats the command in its output, so it is not printed here as well.
      if (!Transmit(new Dictionary<string, object> { { "t", "command" }, { "text", line } }).Result) Print("There is no connection right now.");
    }
    return 0;
  }
  // The input stays on the last line, and the output of the server moves up above it.
  static readonly object screen = new object();
  static readonly List<string> sent = new List<string>();
  static string typed = "";
  static int caret;
  static bool prompt;
  static void Print(string text) {
    lock (screen) {
      Console.Write((prompt ? "\r\x1b[K" : "") + text + "\r\n");
      if (prompt) Draw();
    }
  }
  static void Draw() {
    // A command that is wider than the window shows the part around the cursor.
    int room = Math.Max(10, Console.WindowWidth - 4), from = Math.Max(0, caret - room);
    string part = typed.Substring(from, Math.Min(room, typed.Length - from));
    int back = part.Length - (caret - from);
    Console.Write("\r\x1b[K\x1b[0m> " + part + (back > 0 ? "\x1b[" + back + "D" : ""));
  }
  static string Type() {
    int at = sent.Count;
    lock (screen) { typed = ""; caret = 0; prompt = true; Draw(); }
    while (true) {
      var k = Console.ReadKey(true);
      lock (screen) {
        switch (k.Key) {
          case ConsoleKey.Enter:
            string line = typed;
            if (line.Trim() != "" && (sent.Count == 0 || sent[sent.Count - 1] != line)) sent.Add(line);
            typed = ""; caret = 0; Draw();
            return line;
          case ConsoleKey.Backspace: if (caret > 0) typed = typed.Remove(--caret, 1); break;
          case ConsoleKey.Delete: if (caret < typed.Length) typed = typed.Remove(caret, 1); break;
          case ConsoleKey.LeftArrow: if (caret > 0) caret--; break;
          case ConsoleKey.RightArrow: if (caret < typed.Length) caret++; break;
          case ConsoleKey.Home: caret = 0; break;
          case ConsoleKey.End: caret = typed.Length; break;
          case ConsoleKey.Escape: typed = ""; caret = 0; break;
          case ConsoleKey.UpArrow: if (at > 0) { typed = sent[--at]; caret = typed.Length; } break;
          case ConsoleKey.DownArrow: if (at < sent.Count) { typed = ++at < sent.Count ? sent[at] : ""; caret = typed.Length; } break;
          default: if (!char.IsControl(k.KeyChar)) typed = typed.Insert(caret++, k.KeyChar.ToString()); break;
        }
        Draw();
      }
    }
  }
  static async Task<bool> Transmit(object o) {
    var s = socket;
    if (s == null || s.State != WebSocketState.Open) return false;
    await sending.WaitAsync();
    try { await s.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(Json.Serialize(o))), WebSocketMessageType.Text, true, CancellationToken.None); return true; }
    catch (Exception) { return false; }
    finally { sending.Release(); }
  }
  // Colors stay. Everything else that could control the terminal is removed, because the text comes from a server.
  static string Clean(string s) { return Regex.Replace(Regex.Replace(s, "\x1b\\](?:[^\x07\x1b]|\x1b(?!\\\\))*(?:\x07|\x1b\\\\)?|\x1b(?!\\[[0-9;]*m)(?:\\[[0-9;?]*[A-Za-z])?", ""), "[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f-\x9f]", ""); }
  static string Plain(string s) { return Regex.Replace(s ?? "", @"\p{C}", ""); }
  static async Task Listen(string server) {
    long last = 0;
    string run = "";
    int tries = 0;
    var buffer = new byte[1 << 16];
    while (true) {
      try {
        var c = Read(Call("POST", "/servers/" + server + "/connect", "{}"));
        var url = new UriBuilder(panel + (string)c["relayUrl"] + "/console") { Query = "after=" + last };
        url.Scheme = url.Scheme == "https" ? "wss" : "ws";
        using (var s = new ClientWebSocket()) {
          s.Options.SetRequestHeader("Authorization", "Bearer " + key);
          s.Options.AddSubProtocol("airlink");
          s.Options.AddSubProtocol((string)c["token"]);
          await s.ConnectAsync(url.Uri, CancellationToken.None);
          socket = s;
          var renew = DateTime.UtcNow.AddSeconds(20);
          var text = new MemoryStream();
          Task<WebSocketReceiveResult> next = null;
          while (s.State == WebSocketState.Open) {
            if (next == null) next = s.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None);
            // A fresh token shortly before the old one ends keeps the connection open.
            if (await Task.WhenAny(next, Task.Delay(5000)) != next || DateTime.UtcNow > renew) {
              if (DateTime.UtcNow > renew) {
                await Transmit(new Dictionary<string, object> { { "t", "auth" }, { "token", Read(Call("POST", "/servers/" + server + "/connect", "{}"))["token"] } });
                renew = DateTime.UtcNow.AddSeconds(20);
              }
              if (!next.IsCompleted) continue;
            }
            var r = await next;
            next = null;
            if (r.MessageType == WebSocketMessageType.Close) break;
            text.Write(buffer, 0, r.Count);
            if (!r.EndOfMessage) continue;
            var e = Read(Encoding.UTF8.GetString(text.ToArray()));
            text = new MemoryStream();
            string kind = (string)e["t"];
            if (kind == "hello") {
              tries = 0;
              // A restarted daemon counts from the start again.
              if (run != "" && run != (string)e["run"] && last > 0) { run = (string)e["run"]; last = 0; break; }
              run = (string)e["run"];
            }
            if (kind == "hello" || kind == "lines")
              foreach (Dictionary<string, object> l in (System.Collections.IEnumerable)e["lines"]) {
                last = Convert.ToInt64(l["s"]);
                object code;
                Print((l.TryGetValue("c", out code) && code != null ? "\x1b[94m* " + Clean(((string)code).Replace('_', ' ')) + " " : "") + Clean((string)l["x"]) + "\x1b[0m");
              }
            else if (kind == "state") Print("\x1b[90m* " + Clean((string)e["state"]) + "\x1b[0m");
          }
        }
      } catch (Exception e) {
        Exception x = e is AggregateException ? e.InnerException : e;
        if (Status(x) == 401 || Status(x) == 403) { Print(Status(x) == 401 ? "This window is too old. Open it again from the panel." : Reason(x)); if (!Quiet) Thread.Sleep(15000); Environment.Exit(1); }
      }
      socket = null;
      if (tries++ == 1) Print("\x1b[90m* Connection lost. Trying again.\x1b[0m");
      await Task.Delay(Math.Min(15000, 500 * (1 << Math.Min(tries, 5))));
    }
  }
}
