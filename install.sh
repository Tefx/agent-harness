#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"

root="$(cd -- "$(dirname -- "$0")" && pwd -P)"
selector=()
verbose=()
while (($#)); do
    case "$1" in
        --overlay)
            if (($# < 2)) || [[ -z "$2" || "$2" == --* ]]; then
                printf '%s\n' '--overlay requires a directory' >&2
                exit 2
            fi
            selector+=("$1" "$2"); shift 2 ;;
        --no-overlay) selector+=("$1"); shift ;;
        -v|--verbose) verbose=(--verbose); shift ;;
        -h|--help)
            printf '%s\n' 'Usage: install.sh [--overlay DIR | --no-overlay] [-v | --verbose]' \
                'Install Public Core with an optional overlay and synchronize the local Larva registry.' \
                'If neither flag is set, use HARNESS_OVERLAY_DIR or detect a populated private/ checkout.'
            exit 0 ;;
        *) printf 'Unknown option: %s\n' "$1" >&2; exit 2 ;;
    esac
done

# Persistent symlinks must not point into linked worktrees or temporary checkouts.
git_dir="$(git -C "$root" rev-parse --absolute-git-dir)"
common_dir="$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)"
if [[ "$git_dir" != "$common_dir" || "$root/" == /tmp/* || "$root/" == /private/tmp/* ]]; then
    printf '%s\n' 'Install requires a durable standalone checkout, not a linked worktree or temporary checkout.' >&2
    exit 1
fi

if [[ -x "$root/.venv/bin/python" ]]; then
    python="$root/.venv/bin/python"
else
    python="$(command -v python3)"
fi
if ! "$python" -c 'import yaml' >/dev/null 2>&1; then
    printf '%s\n' "PyYAML is unavailable; run 'uv sync --locked' first." >&2
    exit 1
fi

build=("$python" "$root/scripts/build.py")
overlay="$("${build[@]}" ${selector[@]+"${selector[@]}"} --resolve-overlay)"
if [[ -n "$overlay" ]]; then
    selector=(--overlay "$overlay")
else
    selector=(--no-overlay)
fi
if [[ -n "$overlay" && -f "$overlay/.env" ]]; then
    dotenv="$overlay/.env"
else
    dotenv="$root/.env"
fi
if [[ -f "$dotenv" ]]; then
    set -a
    # The selected checkout and its .env are trusted local configuration.
    source "$dotenv"
    set +a
fi

"${build[@]}" "${selector[@]}" ${verbose[@]+"${verbose[@]}"} --install
if [[ "${PI_OFFLINE:-}" != 1 ]] && ! [[ -f "$HOME/.local/bin/larva" && -x "$HOME/.local/bin/larva" ]] \
    && ! command -v larva >/dev/null && command -v uv >/dev/null; then
    uv tool install --upgrade "larva>=0.8.12"
fi
"$python" "$root/scripts/sync_larva.py" "${selector[@]}" --prune
