"""Checks a built watcher end to end on a build machine (.github/workflows/watchers.yml): a stand-in for Saxi listens
on this machine, the watcher runs against it, and the check passes once a window with a program name arrives (about
65 s: the watcher sends once a minute).

  ci-smoke.py <the watcher's command...>
  POKE=<command>        run every 5 s: moves the mouse, so the machine doesn't count as away
  EXPECT_TITLE=<text>   a window with this title must arrive too
"""
import http.server, json, os, subprocess, sys, tempfile, threading, time
from pathlib import Path

got = []


class Saxi(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        events = json.loads(self.rfile.read(int(self.headers["Content-Length"]))).get("events", [])
        got.extend(events)
        out = json.dumps({"stored": len(events), "paused_until": None, "screen": True}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *args):
        pass


server = http.server.HTTPServer(("127.0.0.1", 0), Saxi)
threading.Thread(target=server.serve_forever, daemon=True).start()
home = Path(tempfile.mkdtemp())
env = dict(os.environ, SAXI_HOME=str(home), SAXI_URL=f"http://127.0.0.1:{server.server_port}", SAXI_TOKEN="smoke", SAXI_NO_DIALOGS="1")
watcher = subprocess.Popen(sys.argv[1:] + ["run"], env=env)
poke, want = os.environ.get("POKE"), os.environ.get("EXPECT_TITLE")
end = time.time() + 150
while time.time() < end and not any(e.get("app") for e in got):
    if poke:
        subprocess.run(poke, shell=True)
    time.sleep(5)
(home / "stop").write_text("stop")
try:
    watcher.wait(60)
except subprocess.TimeoutExpired:
    watcher.kill()

log = home / "watcher.log"
print(log.read_text(encoding="utf-8") if log.exists() else "(no log)")
for e in got:
    print(json.dumps(e))
named = [e for e in got if e.get("app")]
print(f"{len(named)} windows with a program; with a title: {sum(bool(e['title']) for e in named)}; "
      f"with words read off the screen: {sum(bool(e.get('screen')) for e in named)}")
if not named:
    sys.exit("No window arrived.")
if want and not any(e["title"] == want for e in named):
    sys.exit(f"No window titled {want!r} arrived.")
