---
title: Deploy jaiph
permalink: /how-to/deploy
diataxis: how-to
---

# Deploy jaiph in your own image or pod

Jaiph runs a program directly on the machine where you start it, and it does not include a sandbox. If you want to isolate a run, start `jaiph` inside a container, a Kubernetes pod, a CI runner, or another sandbox you already operate. This guide shows how.

Each release publishes a runner image to GHCR: `ghcr.io/jaiphlang/jaiph-runtime` (`:<version>`, `:v<version>`, and `:latest` on a stable tag; `:nightly` on the rolling nightly). It has `jaiph`, `python3`, `git`, `curl`, `claude`, `cursor-agent`, `codex`, and `chrome-headless-shell` on `PATH`, running as uid `10001`. It is not a sandbox and not a language toolchain. Layer script interpreters your programs need (`node`, `go`, and so on) in a derived image.

The image includes headless Chrome so a program or its tests can take screenshots and drive a browser. It is the Chrome for Testing `chrome-headless-shell` build at `/usr/local/bin/chrome-headless-shell`, and `CHROME_PATH` points to it. Pass that path to Puppeteer or Playwright as the executable path. Inside a container Chrome has no usable sandbox, so pass `--no-sandbox`:

```bash
chrome-headless-shell --no-sandbox --screenshot=shot.png --window-size=1280,800 file:///work/page.html
``` From a clone, `./docs/build-jaiph-dev-image.sh` builds the same image locally (`docs/install-from-local.sh` does not).

A complete, apply-ready Kubernetes example lives at [`docs/deploy/k8s.yaml`](https://github.com/jaiphlang/jaiph/blob/main/docs/deploy/k8s.yaml). The example uses the published image. Pin a version tag in production.

## Isolation is yours

`jaiph run`, `jaiph serve`, and `jaiph mcp` execute as ordinary host processes. They do not drop capabilities, clone a workspace snapshot, or filter the environment into a sandbox allowlist. Sterile script env, the prompt scrub, `env { }`, and `--env` only shape the `env` of each child process. They do not isolate a tool-using agent from the rest of that user — see [Why Jaiph](why-jaiph.md).

- **Workspace content is your responsibility.** Everything you mount or copy into the process working directory is visible to scripts and agent backends, including gitignored secrets. Do not mount files you would not hand to the agent.
- **Hardening is yours to configure.** Container and pod settings (read-only root filesystem, dropped capabilities, network policy, non-root UID, resource limits) belong at the deployment layer.

## Dedicated user or container

The curl installer writes `~/.local/bin` and does not create a system user. `jaiph run` on a laptop is your user. A coding-agent `prompt` is that same user.

To keep Jaiph off the rest of your session, run the **whole** process — CLI, runner, scripts, and agent — as an account that does not own your other terminals, browser, or `$HOME`. Create that account yourself. Options:

- A container or pod (sections below). The image user is the boundary.
- Linux `systemd` `User=` / `Group=` on a `jaiph serve` unit, with the workspace and a `$HOME` for agent CLI logins owned by that account.
- `sudo -u jaiph jaiph run …` on a workspace that account can write.

That account still needs only the keys the program uses (backend credentials, `--env` grants). Do not copy your login environment into it.

This isolates Jaiph from **you**. It does not isolate the agent from a script in the same run: they share that account. A token granted for `gh push` is still visible to a live agent that can run a shell. For that split, use two invocations — implement with no token, then a scripts-only run that grants it — or do not start a `prompt` next to the privileged script.

## Run one program in a container you own

Mount your working directory and run the CLI as the container command. The published image has `jaiph`, `claude`, `cursor-agent`, `codex`, and `chrome-headless-shell` on `PATH`:

```bash
# claude backend (Anthropic)
docker run --rm -e ANTHROPIC_API_KEY -v "$PWD":/work -w /work \
  ghcr.io/jaiphlang/jaiph-runtime:latest jaiph run flow.jh
```

The credential env var depends on the backend the entry file selects:

```bash
# cursor backend
docker run --rm -e CURSOR_API_KEY -v "$PWD":/work -w /work \
  ghcr.io/jaiphlang/jaiph-runtime:latest jaiph run flow.jh

# codex backend (OpenAI HTTP API)
docker run --rm -e OPENAI_API_KEY -v "$PWD":/work -w /work \
  ghcr.io/jaiphlang/jaiph-runtime:latest jaiph run flow.jh
```

`-e ANTHROPIC_API_KEY` with no `=value` forwards the value from your shell environment. The `claude` backend also accepts `CLAUDE_CODE_OAUTH_TOKEN` in place of `ANTHROPIC_API_KEY`. A program with no `prompt` step needs no credential at all. Run artifacts land under `/work/.jaiph/runs/` when `/work` is your bind-mounted directory.

## In CI

Jaiph already runs headless on a standard Linux runner. Install the CLI (`docs/install` or `docs/install-from-local.sh`), install any agent CLI your programs need, and run `jaiph run flow.jh`. A GitHub-hosted Linux runner is itself a virtual machine; that outer boundary is the sandbox.

Use the published image when you want `jaiph` and the agent CLIs already installed. Fit the one-shot `docker run` above into any CI step:

```yaml
- name: Run jaiph
  run: |
    docker run --rm -e ANTHROPIC_API_KEY -v "$PWD":/work -w /work \
      ghcr.io/jaiphlang/jaiph-runtime:latest jaiph run flow.jh
```

## Kubernetes

Create the `jaiph-credentials` Secret out-of-band first, then apply the example manifest. Pin `image:` to a version tag before production apply:

```bash
kubectl create secret generic jaiph-credentials \
  --from-literal=JAIPH_SERVE_TOKEN="$(openssl rand -hex 32)" \
  --from-literal=ANTHROPIC_API_KEY="sk-ant-..."   # only the backend key(s) your programs use
kubectl apply -f docs/deploy/k8s.yaml
```

The Deployment references the Secret as a required `envFrom`, so a missing Secret holds the pod in `CreateContainerConfigError` instead of ever starting an unauthenticated runner.

The manifest runs `jaiph serve --host 0.0.0.0` as a long-lived HTTP runner (see [Serve defs over HTTP](serve.md)), with `JAIPH_SERVE_TOKEN` sourced from the Secret and liveness and readiness probes on `GET /healthz`, which stays open and needs no bearer token. The same Service port serves both the REST and OpenAPI API and MCP Streamable HTTP at `POST /mcp`. The example sets:

- **Pod hardening by default.** `runAsNonRoot`, `allowPrivilegeEscalation: false`, all capabilities dropped, the `RuntimeDefault` seccomp profile, `readOnlyRootFilesystem: true`, and `automountServiceAccountToken: false`. Programs never talk to the Kubernetes API, so they get no API credential to leak. `runAsUser` / `runAsGroup` are `10001`, matching the published image.
- **Writable mounts only where required.** Program sources stay read-only as a ConfigMap at `/work`. Run artifacts go to a dedicated `emptyDir` at `/jaiph/runs` set by `JAIPH_RUNS_DIR`. Two more `emptyDir` volumes cover `/tmp` and a writable `$HOME`.
- **Single replica by design.** The manifest pins `replicas: 1` with a `Recreate` strategy. `jaiph serve` holds its run registry, concurrency cap, and idempotency index in process with no shared store, so running more than one replica is not supported. Scale vertically with more resources and `JAIPH_SERVE_MAX_CONCURRENT`, not by adding replicas. See [Serve, deployment topology](serve.md#deployment-topology).
- **TLS at the ingress.** `jaiph serve` speaks plain HTTP. The Service stays `ClusterIP`, and you terminate TLS at an Ingress or gateway in front of it. Do not expose the token-guarded API to the internet without TLS.
- **Authentication.** The example does not pass `--allow-anonymous`, so the Secret is mandatory. `JAIPH_SERVE_TOKEN` is the single-operator shared secret shown here. For multiple company users, configure OIDC or JWT instead. See [Authenticate and authorize](serve.md#7-authenticate-and-authorize).

Isolation is the pod boundary. There is no jaiph-managed sandbox inside.

## Related

- [Why Jaiph](why-jaiph.md) — spawn-env and journal rules vs a process sandbox.
- [Serve defs over HTTP](serve.md), the `jaiph serve` API that the Kubernetes manifest exposes.
- [Environment variables](env-vars.md), covering `JAIPH_SERVE_TOKEN` and the rest.
