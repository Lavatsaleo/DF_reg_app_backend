# Digital Futures: deployment guide

The Digital Futures registration portal runs as two Docker images plus a MySQL database and
MinIO for document storage. This guide is for whoever hosts the Test and Production environments.

## 1. What runs

| Container | Image | Listens on | Role |
| --- | --- | --- | --- |
| `web` | `19631/df-frontend` | 8080 (HTTP) | nginx: serves the React site and forwards `/api/*` to `api` |
| `api` | `19631/df-backend` | 5000 (HTTP, internal only) | Node.js API; applies database migrations when it starts |
| `mysql` | `mysql:8.4` (optional) | 3306 (internal only) | Database, unless a managed MySQL 8 is used |
| `minio` | `cgr.dev/chainguard/minio` | 9000 (internal only) | Document storage (ID cards, certificates) on a persistent volume |

```
 Internet ──HTTPS──> [ load balancer / reverse proxy with the certificate ]
                                   │ HTTP
                                   ▼
                          web :8080 (nginx)
                           ├─ /           -> static site (single-page app)
                           ├─ /healthz    -> health check
                           └─ /api/*      -> api :5000 ──> MySQL 3306
                                                     └──> MinIO 9000
                                                     └──> SMTP (outbound email)
```

Only `web` is exposed. The API, database and storage must not be reachable from the internet.

## 2. Images and access

Images are built by GitHub Actions in the two repositories and published as **public** images on
Docker Hub, under the account `19631`:

| Image | Built from |
| --- | --- |
| [`19631/df-backend`](https://hub.docker.com/r/19631/df-backend) | github.com/Lavatsaleo/DF_reg_app_backend |
| [`19631/df-frontend`](https://hub.docker.com/r/19631/df-frontend) | github.com/Lavatsaleo/DF_reg_app_frontend |

Tags:

| Tag | When it is published | Use for |
| --- | --- | --- |
| `test` | every push to the `Test` branch | **Test** environment |
| `prod` | every push to the `master` branch | **Production** environment |
| `sha-<commit>` | every build | pinning or rolling back to an exact build |
| `1.2.3` | a release tag `v1.2.3` (optional) | marking a release |

No sign-in is needed to pull:

```
docker pull 19631/df-backend:test
docker pull 19631/df-frontend:test
```

Docker Hub limits anonymous pulls per IP address. If a host pulls often (for example, autoscaling),
sign in with a read-only Docker Hub token to raise the limit.

The images are public and contain no secrets: every password, key and address is passed as an
environment variable at run time.

## 3. Configuration

### API container (`df-backend`)

Every setting is listed and explained in [`.env.example`](.env.example). The essentials:

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | `mysql://user:password@host:3306/database`. Add `?sslaccept=strict` for Azure Database for MySQL. |
| `AUTH_TOKEN_SECRET` | yes | 48+ random characters, different per environment. |
| `FRONTEND_BASE_URL` | yes | Public HTTPS address of the site, e.g. `https://digitalfutures.duckdns.org`. Used in email links and as the only allowed browser origin. |
| `MINIO_ENDPOINT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_BUCKET` | yes | MinIO address (`http://minio:9000` in the compose file), credentials and the private bucket for applicant documents. The API creates the bucket on first start. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_FROM_EMAIL` | yes | Invitations, one-time codes, password resets and rejection reasons are all sent by email. STARTTLS is enforced on port 587. |
| `SMTP_AUTH_TYPE`, `SMTP_OAUTH_TENANT_ID`, `SMTP_OAUTH_CLIENT_ID`, `SMTP_OAUTH_CLIENT_SECRET` | for Microsoft 365 | Set `SMTP_AUTH_TYPE=oauth2` to sign in with an Entra ID app (client credentials) instead of `SMTP_PASS`. |
| `BULK_EMAIL_BATCH_SIZE`, `BULK_EMAIL_DELAY_MS` | no | "Send test links to everyone waiting" and "Remind people to finish their application": emails per run (default 100) and pause between emails (default 2000 ms). Keep runs small on Gmail (about 500 recipients a day). |
| `APPLICATIONS_CLOSED_COUNTRIES` | no | Countries not yet open for applications, comma separated (default `Zambia`). Applicants who choose one see when it opens and can leave an email or phone number. Set to `none` when every country is open, then run `docker compose up -d`. |
| `NODE_ENV` | set by the image | `production`. |
| `RUN_MIGRATIONS` | no (default `true`) | Applies database migrations on start. With more than one API replica, set `false` and run migrations once per release (below). |
| `TRUST_PROXY` | no | Leave empty when the proxies in front are on private addresses. If the HTTPS proxy has a public address, set the number of proxies in front of the API. |

The API needs outbound access to the database, the storage endpoint and the SMTP server.

### Web container (`df-frontend`)

| Variable | Default | Notes |
| --- | --- | --- |
| `BACKEND_UPSTREAM` | `backend:5000` | Host and port of the API container (the compose file sets `api:5000`). |
| `CLIENT_MAX_BODY_SIZE` | `25m` | Largest request accepted (document uploads). |

## 4. Web server and routing

The `web` container already contains the nginx configuration
([`frontend/nginx/default.conf.template`](https://github.com/Lavatsaleo/DF_reg_app_frontend/blob/Test/nginx/default.conf.template)):

- `/api/*` is proxied to the API with `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`. The site and API share one address, so there is no cross-origin traffic.
- Every other path returns `index.html` (single-page app routes such as `/apply/physical-academy`, `/staff/committee`, `/reset-password/<token>`, `/participant-registration/<token>`).
- `/assets/*` is cached for a year (file names change with every build); pages are not cached.
- Security headers: HSTS, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`. The page's Content Security Policy is built into `index.html`.
- `/healthz` returns `200 ok` for health probes.

What the hosting layer in front of `web` needs to do:

1. End HTTPS with a valid certificate for each address, and redirect HTTP to HTTPS.
2. Forward all paths to `web:8080`, keeping the `Host` header and setting `X-Forwarded-For` and `X-Forwarded-Proto: https`.
3. Allow request bodies of at least 25 MB and a 120-second timeout (document uploads).
4. Use `GET /healthz` on port 8080 as the health probe.

No other routing is needed: one address serves both the site and `/api`.

## 5. First deployment (Docker Compose)

```
cd deploy
cp .env.example .env               # fill in every value
docker compose --profile bundled up -d    # with the bundled MySQL container
# or: docker compose up -d                # with a managed MySQL database (DATABASE_URL in .env)
docker compose logs -f api         # wait for "running on port 5000"
```

Then, once per environment:

1. **Load the skills test questions:**
   `docker compose exec api npm run seed:basic-skills`
2. **Create the first super admin.** Set `BOOTSTRAP_ADMIN_TOKEN` in `.env` to a random value of 24+ characters, run `docker compose up -d api`, then:
   ```
   curl -X POST https://<site>/api/auth/bootstrap-admin \
     -H "Content-Type: application/json" -H "X-Bootstrap-Token: <token>" \
     -d '{"fullName":"...","email":"...","password":"<12+ characters, mixed case, number, symbol>"}'
   ```
   This works only while there are no staff accounts. Afterwards remove `BOOTSTRAP_ADMIN_TOKEN` and run `docker compose up -d api` again. Further staff are added from the app.
3. **Check:** open the site, sign in at `/staff/committee`, and confirm an email arrives (use "Forgot your password?").

## 6. Updating and rolling back

```
docker compose pull && docker compose up -d     # migrations run as the API starts
```

To roll back, set `IMAGE_TAG` to the previous version or `sha-<commit>` and run `docker compose up -d`.
(Pin the rollback this way: the next push to the branch deploys again over it.)

### Automatic deployment (push to deploy)

Once set up, every push is deployed without anyone signing in to the server:

```
push to master ─> GitHub Actions builds the image ─> Docker Hub (19631/df-backend:prod)
                                                  └─> SSH to the Production server: "deploy api"
                                                        └─> deploy.sh: docker compose pull api, up -d api,
                                                            waits until healthy (migrations run here)
```

The same happens for `Test` (tag `test`, Test server) and for the frontend (`deploy web`). The backend
and frontend repositories deploy independently; `deploy.sh` runs one deployment at a time. If the new
container does not become healthy within 5 minutes, the GitHub run fails and shows its last log lines.

**One-time setup on each server** (Test and Production separately):

1. Copy `deploy.sh` into the folder that holds `docker-compose.yml` and `.env`, for example
   `/opt/digital-futures/`, and run `chmod 755 /opt/digital-futures/deploy.sh`.
   It needs Docker Compose v2 and `flock` (part of util-linux, already on Ubuntu and Debian).
2. Use a dedicated account for deployments, for example `sudo adduser --disabled-password dfdeploy`
   and `sudo usermod -aG docker dfdeploy`. Membership of the `docker` group is close to root access,
   which is why step 3 locks the key to the deploy script.
3. On your own computer, create a key used only for this: `ssh-keygen -t ed25519 -f df-deploy-prod -N "" -C "github-actions-deploy"`.
   Add the **public** key (`df-deploy-prod.pub`) to `/home/dfdeploy/.ssh/authorized_keys` as one line, with this prefix:
   ```
   command="/opt/digital-futures/deploy.sh",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty ssh-ed25519 AAAA... github-actions-deploy
   ```
   With `command=`, the key can only run the deploy script, whatever the caller asks for, and the script
   accepts only `deploy api` or `deploy web`.
4. Get the server's host key: `ssh-keyscan -p 22 <server address>`. Check the fingerprint against the
   server (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`) before trusting it.
5. Allow SSH to the server from GitHub's runners. They have changing addresses, so the port must accept
   connections from the internet (key-only login, password login off). If ICT will not allow this, use a
   **self-hosted GitHub runner** on the server instead: it only makes outbound connections. Ask for this
   variant if needed.

**One-time setup in GitHub**, in **both** repositories (backend and frontend):
Settings > Environments > create `production` (and `test` for the Test server), then add:

| Name | Kind | Value |
| --- | --- | --- |
| `DEPLOY_HOST` | secret | server address, e.g. `203.0.113.10` |
| `DEPLOY_USER` | secret | `dfdeploy` |
| `DEPLOY_SSH_KEY` | secret | the whole **private** key file `df-deploy-prod` |
| `DEPLOY_KNOWN_HOSTS` | secret | the line(s) from `ssh-keyscan` in step 4 |
| `DEPLOY_PORT` | variable | only if SSH is not on port 22 |

Then delete the private key file from your computer. Use a different key for Test and Production.
Optional: under the `production` environment, tick **Required reviewers** so someone must approve each
production deployment in GitHub before it runs (free for public repositories; private repositories
need a paid GitHub plan).

Until `DEPLOY_HOST` is set for an environment, pushes still publish the image and the deploy step is
skipped with a notice, so nothing breaks before the server is ready.

To deploy by hand (for example after changing `.env`): `/opt/digital-futures/deploy.sh deploy api`.
Migrations only add to the database, so a rollback of the code is safe; restoring data needs a backup.

With several API replicas (`RUN_MIGRATIONS=false`), run migrations once before starting the new version:
`docker compose run --rm api npx prisma migrate deploy`

## 7. Backups and data protection

- Back up the MySQL database daily (managed MySQL backups, or `mysqldump` from the `mysql` container) and the document bucket (the `minio_data` volume or the storage service's own backup). Keep backups encrypted and test a restore.
- The bucket holds ID and disability documents: it must stay private, with credentials limited to that one bucket.
- The database must accept connections only from the API.
- Keep `.env` out of version control and rotate any secret that has been shared in chat or email.

## 8. Environments

| | Test | Production |
| --- | --- | --- |
| Address | `https://digitalfutures.duckdns.org` (current) | to be confirmed by Sightsavers |
| Image tag | `test` (from the `Test` branch) | `prod` (from the `master` branch) |
| `.env` | `IMAGE_TAG=test`, `DEPLOY_ENV=test` | `IMAGE_TAG=prod`, `DEPLOY_ENV=prod` |
| Data | test data only | live applicant data |
| Email | real SMTP, test recipients | real SMTP |

Each environment needs its own database, bucket, secrets and `.env`.
