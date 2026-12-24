"""Package the release skill as a portable guide plugin with no app connection."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import stat
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent


def build(skill, version):
    # Restrict the portable manifest to the four documented fields. The only
    # variable inputs are the two known package names and a release version.
    if skill not in ("dot-messaging", "dot-room") or not re.fullmatch(
        r"[0-9]+\.[0-9]+\.[0-9]+", version
    ):
        raise SystemExit("Invalid package identity")
    manifest = {
        "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        "name": f"{skill}-guide",
        "version": version,
        "description": f"Guided setup for your own {skill.replace('-', ' ').title()} Site.",
    }
    files = {"plugin.json": (json.dumps(manifest, indent=2) + "\n").encode()}
    with ZipFile(ROOT / "release" / f"{skill}-{version}.zip") as source:
        for entry in source.infolist():
            path = entry.filename
            if not path.startswith(skill + "/") or not re.fullmatch(
                r"[A-Za-z0-9_./-]+", path
            ) or any(part in ("", ".", "..") for part in path.removesuffix("/").split("/")):
                raise SystemExit(f"Unsafe skill path {path!r}")
            if entry.is_dir():
                continue
            dest = "skills/" + path
            if dest in files or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG):
                raise SystemExit(f"Duplicate or non-regular skill file {path!r}")
            files[dest] = source.read(entry)
    if not files.get(f"skills/{skill}/SKILL.md"):
        raise SystemExit("Missing skill instructions")

    # Fixed metadata and uncompressed entries avoid Git timestamp, host OS
    # and compression library differences across local and CI builds.
    buffer = BytesIO()
    with ZipFile(buffer, "w") as guide:
        for path, data in sorted(files.items()):
            entry = ZipInfo(path, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            guide.writestr(entry, data)
    return buffer.getvalue()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify the published guide without writing")
    args = parser.parse_args()
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    skill, version = package["name"], package["version"]
    data = build(skill, version)
    filename = f"{skill}-guide-{version}.zip"
    if args.check:
        target = "release" if package.get("publishedVersion",version) != version else "downloads"
        if (ROOT / target / filename).read_bytes() != data:
            raise SystemExit(f"Guide mismatch for {filename}")
    else:
        (ROOT / "release" / filename).write_bytes(data)
    print(f"{sha256(data).hexdigest()}  {filename}")
