"""Render the guest TLS ingress to stdout. Does not install or start nginx."""

from __future__ import annotations

import argparse
import re
from ipaddress import IPv4Address
from pathlib import Path

VERCEL_ORIGIN = re.compile(r"https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app")


def render(public_ip: str, frontend_origin: str) -> str:
    ip = str(IPv4Address(public_ip))
    if VERCEL_ORIGIN.fullmatch(frontend_origin) is None:
        raise ValueError(
            "frontend origin must be one exact https://project.vercel.app origin"
        )
    template = (
        Path(__file__).with_name("guest.conf.template").read_text(encoding="utf-8")
    )
    return template.replace("__WAYFARER_PUBLIC_IPV4__", ip).replace(
        "__WAYFARER_FRONTEND_ORIGIN__", frontend_origin
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--public-ip", required=True, help="The EC2 instance's certificate IPv4"
    )
    parser.add_argument(
        "--frontend-origin", required=True, help="The deployed Vercel HTTPS origin"
    )
    args = parser.parse_args()
    try:
        config = render(args.public_ip, args.frontend_origin)
    except ValueError as error:
        parser.error(str(error))
    print(config, end="")


if __name__ == "__main__":
    main()
