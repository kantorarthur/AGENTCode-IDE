# Test bridge: speaks LSP to real clangd / pyright for the Playwright mock of the Tauri backend.
import json, os, subprocess, threading, sys, urllib.parse
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

# The demo project run.py copies from fixture/lspdemo; the mocks open it at this path.
ROOT = os.environ.get("UI_DEMO_PROJECT", "/tmp/lspdemo")
events = []
events_lock = threading.Lock()
servers = {}

def emit(event, payload):
    with events_lock:
        events.append({"event": event, "payload": payload})

CAPS = {
    "textDocument": {
        "synchronization": {"didSave": True},
        "completion": {"contextSupport": True, "completionItem": {"snippetSupport": True, "insertReplaceSupport": True, "labelDetailsSupport": True, "documentationFormat": ["markdown", "plaintext"], "resolveSupport": {"properties": ["documentation", "detail"]}}},
        "hover": {"contentFormat": ["markdown", "plaintext"]},
        "signatureHelp": {"contextSupport": True, "signatureInformation": {"documentationFormat": ["markdown", "plaintext"], "parameterInformation": {"labelOffsetSupport": True}, "activeParameterSupport": True}},
        "definition": {"linkSupport": True}, "declaration": {"linkSupport": True}, "references": {},
        "documentSymbol": {"hierarchicalDocumentSymbolSupport": True}, "formatting": {}, "rename": {"prepareSupport": True},
        "publishDiagnostics": {"relatedInformation": True},
    },
    "workspace": {"configuration": True, "workspaceFolders": True},
    "window": {"workDoneProgress": True},
}

class Server:
    def __init__(self, key, name, command):
        self.key, self.name = key, name
        self.proc = subprocess.Popen(command, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.pending = {}
        self.next_id = 1
        self.lock = threading.Lock()
        self.stopping = False
        threading.Thread(target=self.read, daemon=True).start()
        emit("lsp-status", {"server": key, "name": name, "status": "starting", "message": ""})
        answer = self.request("initialize", {"processId": os.getpid(), "rootUri": "file://" + ROOT, "workspaceFolders": [{"uri": "file://" + ROOT, "name": "lspdemo"}], "capabilities": CAPS})
        self.capabilities = answer["capabilities"]
        self.notify("initialized", {})
        emit("lsp-status", {"server": key, "name": name, "status": "ready", "message": ""})

    def send(self, message):
        body = json.dumps(message).encode()
        with self.lock:
            self.proc.stdin.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
            self.proc.stdin.flush()

    def request(self, method, params):
        event = threading.Event()
        with self.lock:
            id = self.next_id; self.next_id += 1
        self.pending[id] = [event, None]
        self.send({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
        event.wait(60)
        return self.pending.pop(id)[1]

    def notify(self, method, params):
        self.send({"jsonrpc": "2.0", "method": method, "params": params})

    def read(self):
        out = self.proc.stdout
        while True:
            length = None
            while True:
                line = out.readline()
                if not line:
                    if not self.stopping:
                        emit("lsp-status", {"server": self.key, "name": self.name, "status": "crashed", "message": "clangd exited with signal 9"})
                    return
                line = line.strip()
                if not line:
                    break
                if line.lower().startswith(b"content-length:"):
                    length = int(line.split(b":")[1])
            message = json.loads(out.read(length))
            if "id" in message and "method" not in message:
                entry = self.pending.get(message["id"])
                if entry:
                    entry[1] = message.get("result")
                    entry[0].set()
            elif "id" in message:
                result = None
                if message["method"] == "workspace/configuration":
                    result = [None for _ in message["params"]["items"]]
                self.send({"jsonrpc": "2.0", "id": message["id"], "result": result})
            elif message["method"] not in ("window/logMessage", "telemetry/event"):
                emit("lsp-notification", {"server": self.key, "method": message["method"], "params": message.get("params")})

def write_compile_commands(folder):
    os.makedirs(folder, exist_ok=True)
    entries = []
    for directory, _, files in os.walk(ROOT):
        if ".agentic_ide" in directory:
            continue
        for name in files:
            if name.endswith((".cpp", ".cc")):
                path = os.path.join(directory, name)
                entries.append({"directory": ROOT, "file": path, "arguments": ["clang++", "-std=c++23", "-Wall", "-Wextra", "-I" + directory, "-I" + ROOT + "/include", "-c", path]})
    json.dump(entries, open(folder + "/compile_commands.json", "w"), indent=2)

def open_document(path, language):
    if language in ("cpp", "c"):
        key, name = "cpp:", "clangd"
        if key not in servers or servers[key].proc.poll() is not None:
            folder = ROOT + "/.agentic_ide/lsp/cpp"
            write_compile_commands(folder)
            servers[key] = Server(key, name, ["clangd", "--background-index", "--header-insertion=never", "--clang-tidy=false", "--log=error", "--compile-commands-dir=" + folder])
    elif language == "python":
        key, name = "python:", "pyright-langserver"
        if key not in servers:
            servers[key] = Server(key, name, ["pyright-langserver", "--stdio"])
    elif language == "go":
        return {"kind": "missing", "tool": "gopls", "hint": "go install golang.org/x/tools/gopls@latest", "installable": True, "language": "go"}
    else:
        return {"kind": "none"}
    server = servers[key]
    return {"kind": "ready", "server": key, "name": name, "rootUri": "file://" + ROOT, "projectUri": "file://" + ROOT, "uri": "file://" + ROOT + "/" + path, "capabilities": server.capabilities}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, value, status=200):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.reply({})

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        query = urllib.parse.parse_qs(url.query)
        if url.path == "/events":
            with events_lock:
                taken = events[:]; events.clear()
            return self.reply(taken)
        if url.path == "/file":
            return self.reply({"content": open(os.path.join(ROOT, query["path"][0])).read()})
        if url.path == "/external":
            return self.reply({"content": open(query["path"][0], errors="replace").read()})
        if url.path == "/kill":
            servers["cpp:"].proc.kill()
            return self.reply({})
        self.reply({}, 404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])) or b"{}")
        if self.path == "/open":
            return self.reply(open_document(body["path"], body["language"]))
        server = servers.get(body.get("server"))
        if self.path == "/request":
            return self.reply({"result": server.request(body["method"], body["params"]) if server else None})
        if self.path == "/notify":
            if server:
                server.notify(body["method"], body["params"])
            return self.reply({})
        if self.path == "/stop":
            if server:
                server.stopping = True
                server.proc.kill()
                servers.pop(body["server"], None)
                emit("lsp-status", {"server": body["server"], "name": server.name, "status": "stopped", "message": ""})
            return self.reply({})
        self.reply({}, 404)

ThreadingHTTPServer(("127.0.0.1", 4181), Handler).serve_forever()
