"""Validate the framework's documents and exercise its policy with invented examples.

This utility has no application, production, or agent-session access. The scenario
function is a compact policy fixture, not an automation that chooses real work.
Run from any checkout with Python 3 and Git.
"""
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
import re
import subprocess
import struct

ROOT = Path(__file__).resolve().parents[2]
PROGRAM = ROOT / "docs/program"
SKILLS = {"tw-goal-manager", "tw-visual-acceptance", "tw-garmin-safety",
          "tw-release-manager", "tw-handoff"}
GOALS = {"TW-UI-FINAL", "GAR-INTEGRATION-FINAL", "GAR-HISTORY-FINAL"}


def documents():
    skills = list((ROOT / ".agents/skills").glob("tw-*/SKILL.md"))
    assert {p.parent.name for p in skills} == SKILLS
    for path in skills:
        match = re.match(r"---\nname: ([a-z0-9-]+)\ndescription: ([^\n]+)\n---\n", path.read_text())
        assert match and match[1] == path.parent.name and 20 < len(match[2]) < 300, path
    fields = set(re.findall(r"^- ([^:]+):", (PROGRAM / "status/TEMPLATE.md").read_text(), re.M))
    for path in (PROGRAM / "status").glob("*.md"):
        if path.stem == "TEMPLATE":
            continue
        filled = dict(re.findall(r"^- ([^:]+): (.+)$", path.read_text(), re.M))
        assert fields == filled.keys() and all(filled.values()), path
    milestones = {}
    names = set()
    for path in (PROGRAM / "goals").glob("*.md"):
        names.add(path.stem)
        content = path.read_text()
        assert re.search(r"^/goal " + path.stem + r":", content, re.M)
        for skill in re.findall(r"\$(tw-[a-z-]+)", content):
            assert skill in SKILLS
        assert "designated writer " + path.stem in content
        for line in content.splitlines():
            if re.match(r"\| (UI|GAR|HIS)-\d\d \|", line):
                key, deps, auth, objective, evidence = [x.strip() for x in line.strip("|").split("|")]
                assert key not in milestones and auth in {"routine", "owner", "natural"}
                assert objective and evidence and path.stem
                milestones[key] = ([] if deps == "-" else deps.split(","), auth)
    assert names == GOALS
    expected_ids = {f"{prefix}-{number:02}" for prefix, count in
                    (("UI", 12), ("GAR", 14), ("HIS", 12))
                    for number in range(1, count + 1)}
    assert milestones.keys() == expected_ids
    for key, (deps, _) in milestones.items():
        assert all(dep in milestones and dep[:3] == key[:3] for dep in deps), key
    visiting, visited = set(), set()
    def visit(key):
        assert key not in visiting, f"Cycle at {key}"
        if key not in visited:
            visiting.add(key)
            for dep in milestones[key][0]:
                visit(dep)
            visiting.remove(key)
            visited.add(key)
    for key in milestones:
        visit(key)
    assert {key for key, (_, auth) in milestones.items() if auth == "owner"} == {"HIS-05", "HIS-06"}
    assert {key for key, (_, auth) in milestones.items() if auth == "natural"} == {"GAR-13", "GAR-14"}
    package = __import__("json").loads((ROOT / "package.json").read_text())
    for script in ("validate", "build", "test", "test:garmin-worker", "typecheck", "lint:ci"):
        assert script in package["scripts"]
    assert (ROOT / "tools/garmin-hosted/check-d27-runtime.mjs").is_file()
    private = re.compile(r"@[\w.-]+\.(?:com|net)|-----BEGIN .* PRIVATE KEY-----|/Users/[^/]+/|AIza[\w-]{30,}")
    links = 0
    for path in [*PROGRAM.rglob("*.md"), *skills, *PROGRAM.rglob("*.html")]:
        content = path.read_text()
        assert not private.search(content), f"Potential private evidence in {path}"
        targets = re.findall(r"\]\(([^)]+)\)", content)
        if path.suffix == ".html":
            targets += re.findall(r'(?:href|src)="([^"]+)"', content)
        for target in targets:
            if "://" in target or target.startswith("#"):
                continue
            target = target.split("#")[0].split("?")[0]
            assert (path.parent / target).exists(), f"{path}: missing {target}"
            links += 1
    images = PROGRAM / "examples/assets"
    for name, dimensions in (("desktop.png", (960, 700)), ("mobile.png", (320, 700)),
                             ("mobile-changed.png", (320, 700))):
        png = (images / name).read_bytes()
        assert png[:8] == b"\x89PNG\r\n\x1a\n" and struct.unpack(">II", png[16:24]) == dimensions
    assert (images / "mobile.png").read_bytes() != (images / "mobile-changed.png").read_bytes()
    print(f"Structure PASS: {len(skills)} skills, {len(milestones)} unique acyclic milestones, {links} local links, checkpoint fields, command references and private-data patterns")


@dataclass(frozen=True)
class PolicyExample:
    complete: bool = False
    authorized: bool = True
    dependencies: bool = True
    independent: bool = False
    gate_failures: int = 0
    advanced: bool = False
    competing_writer: bool = False
    natural_needed: bool = False
    natural_observed: bool = False
    owner_group: str = ""
    requested_group: str = ""
    production: bool = False
    live_authority: bool = False
    checkpoint: bool = False
    new_writer: bool = False
    handoff: bool = False
    skipped_checks: bool = False
    deployed_only: bool = False


def decision(example):
    if example.complete:
        return "skip"
    if example.advanced or example.competing_writer or (example.new_writer and not example.handoff):
        return "reconcile ownership and branch"
    if example.gate_failures >= 3:
        return "hold gate; continue independent work"
    if example.requested_group and example.requested_group != example.owner_group:
        return "hold group"
    if example.production and not example.live_authority:
        return "hold production"
    if example.natural_needed and not example.natural_observed:
        return "await natural evidence; continue independent work"
    if not example.authorized or not example.dependencies:
        return "continue independent work" if example.independent else "consolidate blockers"
    if example.skipped_checks:
        return "report skipped"
    if example.deployed_only:
        return "await behavior evidence"
    if example.checkpoint:
        return "resume from checkpoint"
    return "select authorized milestone"


def scenarios():
    cases = [
        ("Fresh selection", PolicyExample(), "select authorized milestone"),
        ("Interrupted", PolicyExample(checkpoint=True), "resume from checkpoint"),
        ("Completed", PolicyExample(complete=True), "skip"),
        ("Blocked with independent work", PolicyExample(dependencies=False, independent=True), "continue independent work"),
        ("All blocked", PolicyExample(dependencies=False), "consolidate blockers"),
        ("Three failures", PolicyExample(gate_failures=3), "hold gate; continue independent work"),
        ("Branch advanced", PolicyExample(advanced=True), "reconcile ownership and branch"),
        ("Shared-file conflict", PolicyExample(competing_writer=True), "reconcile ownership and branch"),
        ("Missing approval", PolicyExample(authorized=False), "consolidate blockers"),
        ("Unauthorized production", PolicyExample(production=True), "hold production"),
        ("Natural evidence missing", PolicyExample(natural_needed=True), "await natural evidence; continue independent work"),
        ("Wrong historical group", PolicyExample(owner_group="A", requested_group="B"), "hold group"),
        ("Skipped tests", PolicyExample(skipped_checks=True), "report skipped"),
        ("Deployment only", PolicyExample(deployed_only=True), "await behavior evidence"),
        ("Handoff", PolicyExample(checkpoint=True, new_writer=True, handoff=True), "resume from checkpoint"),
        ("Unconfirmed handoff", PolicyExample(new_writer=True), "reconcile ownership and branch"),
        ("Exact group and authority", PolicyExample(owner_group="A", requested_group="A", production=True, live_authority=True), "select authorized milestone"),
    ]
    for name, example, expected in cases:
        actual = decision(example)
        assert actual == expected, (name, expected, actual)
        print(f"PASS {name}: expected / actual = {expected} / {actual}")


def git_visibility():
    def git(cwd, *args):
        return subprocess.check_output(["git", "-C", str(cwd), *args], text=True, stderr=subprocess.PIPE).strip()
    with TemporaryDirectory(prefix="tw-program-fixture-") as temp:
        root = Path(temp)
        remote = root / "remote"
        repo = root / "repo"
        other = root / "other"
        for path in (remote, repo):
            path.mkdir()
        git(remote, "init", "--bare")
        git(repo, "init", "-b", "main")
        git(repo, "config", "user.name", "Synthetic Fixture")
        git(repo, "config", "user.email", "fixture@example.invalid")
        git(repo, "config", "commit.gpgsign", "false")
        git(repo, "config", "core.hooksPath", "/dev/null")
        status = repo / "status.md"
        status.write_text("baseline\n")
        git(repo, "add", "status.md")
        git(repo, "commit", "-m", "baseline")
        git(repo, "remote", "add", "origin", str(remote))
        git(repo, "push", "origin", "main")
        git(repo, "switch", "-c", "assignment")
        git(repo, "push", "origin", "assignment")
        git(repo, "worktree", "add", str(other), "main")
        status.write_text("dirty checkpoint\n")
        assert git(other, "show", "assignment:status.md") == "baseline"
        assert git(other, "show", "origin/assignment:status.md") == "baseline"
        assert (other / "status.md").read_text() == "baseline\n"
        git(repo, "add", "status.md")
        git(repo, "commit", "-m", "checkpoint")
        assert git(other, "show", "assignment:status.md") == "dirty checkpoint"
        assert git(other, "show", "origin/assignment:status.md") == "baseline"
        git(repo, "push", "origin", "assignment")
        git(other, "fetch", "origin")
        assert git(other, "show", "origin/assignment:status.md") == "dirty checkpoint"
        assert git(other, "show", "origin/main:status.md") == "baseline"
    print("PASS Git visibility: dirty, local committed, remote fetched and main states distinct")


if __name__ == "__main__":
    documents()
    scenarios()
    git_visibility()
