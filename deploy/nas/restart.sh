#!/usr/bin/env bash
# Restarts the LumaVault stack on the NAS, for example after changing .env: checks .env, takes
# every container down, brings them back up, and waits until all of them are healthy. Data lives
# in the bind-mounted folders, so this loses nothing. The work is done by upgrade.sh beside it.
exec "$(dirname "$0")/upgrade.sh" __restart "$@"
