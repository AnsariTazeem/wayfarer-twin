from pathlib import Path
from unittest import TestCase

from render_guest import render


class GuestProxyRendererTests(TestCase):
    def test_outputs_exact_origins_and_private_listeners(self):
        rendered = render("203.0.113.9", "https://wayfarer-twin.vercel.app")
        self.assertNotIn("__WAYFARER_", rendered)
        self.assertIn("server_name 203.0.113.9;", rendered)
        self.assertIn('"https://wayfarer-twin.vercel.app"', rendered)
        self.assertIn("proxy_set_header X-Forwarded-Proto https;", rendered)
        self.assertIn("proxy_set_header Sec-WebSocket-Protocol", rendered)
        self.assertIn("proxy_pass http://127.0.0.1:8000;", rendered)
        self.assertIn("location = /ws/live", rendered)
        self.assertIn('"POST:/api/access/session"', rendered)
        self.assertNotIn("listen 80 ", rendered)
        acme = Path(__file__).with_name("acme.conf").read_text(encoding="utf-8")
        self.assertIn("listen 80 default_server;", acme)
        self.assertIn("location ^~ /.well-known/acme-challenge/", acme)
        self.assertNotIn("proxy_pass", acme)

    def test_rejects_invalid_or_unsafe_template_values(self):
        for address in ("127.0.0.1; return 200", "::1", "256.0.0.1"):
            with self.subTest(address=address), self.assertRaises(ValueError):
                render(address, "https://wayfarer-twin.vercel.app")

        for origin in (
            "http://wayfarer-twin.vercel.app",
            "https://wayfarer-twin.vercel.app/",
            "https://wayfarer-twin.vercel.app.evil.example",
            'https://wayfarer-twin.vercel.app"; return 200;',
            "https://*.vercel.app",
        ):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                render("203.0.113.9", origin)
