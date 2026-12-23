"""Test the script that installs the system packages of the CI, with stand-ins for the programs that touch the machine."""

import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[4] / 'scripts' / 'ci' / 'install-system-packages.sh'

UPDATE = 'apt-get update -qq'
INSTALL = 'apt-get install -y -qq -o DPkg::Lock::Timeout=60 pkg-config ffmpeg'
REPAIR = 'dpkg --configure -a'

STAND_INS = {
    'sudo': 'exec "$@"',
    'dpkg': 'echo "dpkg $*" >> "$CALLS"',
    # Each `update` does what its line of the plan says.
    'apt-get': '''echo "apt-get $*" >> "$CALLS"
[ "$1" = update ] || exit 0
case $(sed -n "$(grep -c "^apt-get update" "$CALLS")p" "$PLAN") in
  hangs) exec sleep 30 ;;
  fails) exit 100 ;;
esac''',
}


@pytest.fixture
def install(tmp_path):
    """Return a function that runs the script. It takes what the package server does on each try."""
    programs, calls, plan = tmp_path / 'bin', tmp_path / 'calls.txt', tmp_path / 'plan.txt'
    programs.mkdir()
    for name, body in STAND_INS.items():
        (programs / name).write_text(f'#!/bin/bash\n{body}\n')
        (programs / name).chmod(0o755)

    def run(*tries):
        plan.write_text('\n'.join(tries) + '\n')
        result = subprocess.run(
            ['bash', str(SCRIPT), 'pkg-config', 'ffmpeg'],
            env={'PATH': f'{programs}:/usr/bin:/bin', 'CALLS': str(calls), 'PLAN': str(plan), 'INSTALL_TRY_LIMIT': '1'},
            capture_output=True, text=True, timeout=20, check=False,
        )
        return result.returncode, calls.read_text().splitlines()

    return run


def test_packages_are_installed_once_when_the_server_works(install):
    """Catches: a run that installs twice, or that forgets a package."""
    assert install('works') == (0, [UPDATE, INSTALL])


@pytest.mark.parametrize('first_try', ['hangs', 'fails'])
def test_a_bad_first_try_gets_a_second_one(install, first_try):
    """Catches: a server that hangs and holds the run until somebody cancels it by hand."""
    assert install(first_try, 'works') == (0, [UPDATE, REPAIR, UPDATE, INSTALL])


def test_two_bad_tries_stop_the_run(install):
    """Catches: a run that goes on without its packages, or that never stops trying."""
    returncode, calls = install('fails', 'hangs')

    assert returncode == 124
    assert calls == [UPDATE, REPAIR, UPDATE]
