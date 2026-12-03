"""Serves the site for local testing the way Cloudflare Pages does: any
path that is not a file gets index.html, so /tasks or /task/<id> load the
page. Run from the repository root: python3 tests/serve.py [port]"""
import http.server
import os
import sys


class Handler(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        path = self.translate_path(self.path)
        if not os.path.isfile(path):
            self.path = "/index.html"
        return super().send_head()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
http.server.ThreadingHTTPServer(("", port), Handler).serve_forever()
