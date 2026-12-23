#!/usr/bin/env bash
# install-system-packages.sh <package>...
# For the CI. The package server of the GitHub runners hangs now and then: on 2026-12-23, 8 of 180 installs took from 7 to 20
# minutes, and none of the others went over 228 seconds. So each try has 4 minutes, and there are two.
set -u
limit=${INSTALL_TRY_LIMIT:-4m}
# A cut can leave the previous dpkg alive for a few seconds, so apt waits for its lock.
install="apt-get update -qq && apt-get install -y -qq -o DPkg::Lock::Timeout=60 $*"

# `timeout` goes after `sudo`: only root can stop an apt-get that runs as root.
try_once() { sudo timeout --kill-after=10 "$limit" bash -c "$install"; }

try_once && exit 0
echo "::warning::The system packages were not installed (exit $?). Trying once more."
sudo dpkg --configure -a # the cut may have come halfway through an installation
try_once
