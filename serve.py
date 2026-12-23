"""Runs SURF on this computer. Usage: python3 serve.py [port]"""
import functools
import http.server
import os
import sys
import threading
import webbrowser

HERE = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    # Set here because Windows can report the wrong types for these files
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html",
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".json": "application/json",
        ".wasm": "application/wasm",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


def main():
    # The browser keeps the library per address, so the port stays the same every time
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8420
    url = f"http://localhost:{port}/"
    try:
        server = http.server.ThreadingHTTPServer(
            ("127.0.0.1", port), functools.partial(Handler, directory=HERE)
        )
    except OSError:
        sys.exit(f"Port {port} is in use. If SURF is already running, open {url}")
    print(f"SURF is running at {url}\nKeep this window open. Press Ctrl+C to stop.", flush=True)
    threading.Timer(0.5, webbrowser.open, [url]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
