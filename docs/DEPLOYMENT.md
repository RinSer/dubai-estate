# Deploying

A push to `master` runs [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml):

1. **Test.** Every Python package, the UI, the deploy script, and the real
   production images with their tests run inside them. Pull requests stop here.
2. **Deploy**, only if all of that passed. GitHub connects to the server over SSH
   and [`deploy/deploy.sh`](../deploy/deploy.sh) brings it to that commit.
3. **Check** that https://dubai.rin5er.net answers.

What the script does on the server, in this order:

| Step | If it fails |
|---|---|
| Wait up to 45 minutes for a running data sync, if `elt` has to be replaced | Nothing changed. Re-run the job later. |
| Fast-forward the checkout | Nothing changed. Someone edited a file on the server; it is kept. |
| Build the images | The old version keeps running. |
| Migrate the database | The old version keeps running. |
| Replace `api`, `mcp`, `ui`, and `elt` if its code changed; wait until healthy | The job fails and names the container. Look at its logs on the server. |

It never touches `.env`, volumes, Portainer or Nginx Proxy Manager's settings.
Changes to `.env` are still made by hand on the server.

## Setting it up, once

**1. Check the server.** In `~/dubai-estate`, as the user who deploys:

```bash
git status -sb && git remote -v && docker info --format '{{.ServerVersion}}'
```

- *Not a git repository:* the files were copied there. Connect them to the
  repository without changing any of them, then look at what differs:
  `git init -b master && git remote add origin https://github.com/RinSer/dubai-estate.git && git fetch origin && git reset origin/master && git status`
- *Permission denied for docker:* run `sudo usermod -aG docker $USER` and sign in
  again. This gives that user full control of the machine.

**2. Deploy once by hand**, so that the script is there and you see it work:

```bash
git pull --ff-only && deploy/deploy.sh "$(git rev-parse HEAD)"
```

**3. Make a key that can only deploy.** On your own computer:

```bash
ssh-keygen -t ed25519 -N "" -C github-actions-deploy -f ~/.ssh/dubai-estate-deploy
```

Add it on the server, limited to this one script. Even if the key leaked, all it
could do is deploy a commit that is already on `master`:

```bash
echo "restrict,command=\"\$HOME/dubai-estate/deploy/deploy.sh\" $(cat ~/.ssh/dubai-estate-deploy.pub)" | ssh dubai@SERVER 'cat >> ~/.ssh/authorized_keys'
```

**4. Give GitHub the key.** Create an environment that only `master` can use, and
store the secrets in it. `SERVER` is the address you use for SSH. It has to be
reachable from the internet, and it cannot be `dubai.rin5er.net`: Cloudflare
answers there, and it does not pass SSH on.

```bash
gh api -X PUT repos/RinSer/dubai-estate/environments/production -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
```

```bash
gh api repos/RinSer/dubai-estate/environments/production/deployment-branch-policies -f name=master
```

```bash
gh secret set DEPLOY_SSH_KEY --env production < ~/.ssh/dubai-estate-deploy
```

```bash
ssh-keygen -F SERVER | grep -v '^#' | gh secret set DEPLOY_KNOWN_HOSTS --env production
```

```bash
gh secret set DEPLOY_HOST --env production --body SERVER
```

```bash
gh secret set DEPLOY_USER --env production --body dubai
```

If SSH is not on port 22, set `DEPLOY_PORT` the same way.

**5. Switch it on.**

```bash
gh variable set DEPLOY_ENABLED --body true
```

## Day to day

- **Deploy:** push to `master`.
- **Deploy again** without a change: Actions, CI/CD, Run workflow.
- **Undo a bad change:** `git revert` it and push. Re-running an older job does
  not take the server back. Database migrations are not undone.
- **Pause deploying:** `gh variable set DEPLOY_ENABLED --body false`. Tests still
  run.

The repository is public, so the logs of every run are too. That is why the
script never prints `.env` or container logs.
