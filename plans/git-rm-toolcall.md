# Plan — add `git rm` toolcall

Purpose: The agent sandbox has no file-deletion tool, so retired files become tombstone stubs that require manual cleanup.

Need: a sandbox-safe `git rm <file>` toolcall (staging + app scopes), blocked for frozen-core and secret paths just like `git_commit`, so superseded plans/docs can be fully removed.

Pending example: `git rm plans/modern-kernel-ui-revamp.md` — tombstone stub, safe to remove after PR merge.