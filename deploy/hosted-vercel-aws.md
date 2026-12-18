# Public guest demo: Vercel frontend and AWS backend

This is a deployment checklist, not a live endpoint. Keep the local Docker setup unchanged.
Visitors open straight into **Mission Control**, with no welcome screen or sign-in. While the
first visible page connects, one temporary workspace is allocated; its mission, replay and
archive are isolated from other visitors. Reloading starts with a fresh workspace. Use
**Export JSON** before leaving to keep a local copy. Leaving attempts cleanup; the server
also expires detached and old workspaces. Never use a personal archive in the demo.

## Check the plans before provisioning

1. Use [Vercel Hobby](https://vercel.com/docs/plans/hobby) only for a personal, non-commercial
   demo, and do not enable a trial or paid add-on. Use
   [Standard Protection](https://vercel.com/docs/deployment-protection#standard-protection) for
   previews; the approved production domain must open without a Vercel sign-in. Vercel project
   setup access is separate from visitor access.
2. In the AWS console's Billing and Cost Management home, confirm **Free account plan**,
   a usable credit balance and expiry. This deployment uses eligible AWS Free Tier credits; it
   is not permanently free. AWS closes this plan after six months or when its credits are
   exhausted, whichever occurs first. Stop if any screen asks you to upgrade or add a paid
   feature. Don't join AWS Organizations or switch account plans.
   [AWS Free account plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html).
3. In the chosen region, check estimated EC2, EBS, outbound data and IPv4 usage against that
   balance. Public IPv4's standard price is [USD 0.005 per hour](https://aws.amazon.com/vpc/pricing/)
   before any credit or included allowance. Stop if launch choices are unconfirmed or not
   covered. Do not add an Elastic IP, NAT gateway, load balancer, paid monitoring, Marketplace
   image, or new domain for this path. Review credit usage and stop before the planned expiry.

## Set up one EC2 instance

- In **EC2 → Instances → Launch instances**, choose one official Ubuntu x86-64 AMI and a
  suitable x86-64 size such as `t3.micro` or `t3.small`, both marked Free Tier eligible in the
  selected region. Use an encrypted, eligible `gp3` root volume with default IOPS and throughput.
  Prefer Standard CPU credits if the selected burstable family permits it; don't depend on
  unlimited surplus CPU credits. Use no extra instances.
  [EC2 launch guide](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/EC2_GetStarted.html)
  · [Eligible types, AMIs, storage](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-free-tier-usage.html).
- Under **Network settings**, choose a subnet with internet connectivity, enable auto-assigned
  public IPv4, and restrict SSH to the [AWS-managed EC2 Instance Connect IPv4 prefix list](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-connect-prerequisites.html)
  named `com.amazonaws.<region>.ec2-instance-connect` for the browser console, or to the
  operator's approved IP for a local SSH client. Require IMDSv2 under **Advanced details**.
  HTTPS on 443 is for the served demo; HTTP on 80 is for the ACME
  challenge only. Start with 443 restricted to the tester while verifying. Never publish the
  app port `8000`, Docker daemon or metrics. Accept no unexpected charge or upgrade at Review.
- Install supported patched dependencies on that host, using the
  [official Docker Ubuntu guide](https://docs.docker.com/engine/install/ubuntu/). Build from the
  approved source revision with the [committed snapshot helper](README.md#build-from-a-committed-snapshot),
  not an arbitrary working-directory Docker build. Verify the user-facing image contains
  no private notes, credential files, or archived run data. Run one pinned backend process
  bound to `127.0.0.1:8000`. Keep the existing local archive and its volume on the local system;
  don't mount or sync them into the guest container. Guest data can be deleted or lost on
  expiry, restart or host retirement.

## Issue trusted HTTPS and configure Vercel

1. Use Certbot **5.4 or newer** with webroot support for public IP addresses. On this dedicated
   host, disable Ubuntu's default nginx vhost and install [acme.conf](nginx/acme.conf) as
   `/etc/nginx/conf.d/wayfarer-acme.conf`. The webroot remains reachable on HTTP port 80 at
   `/.well-known/acme-challenge/`; it must return 404 for other paths. Check with the staging
   CA first, then obtain a browser-trusted production certificate:
   [Let's Encrypt's public IP certificate instructions](https://letsencrypt.org/2026/03/11/shorter-certs-certbot).

   ~~~sh
   sudo certbot certonly --cert-name wayfarer-public --webroot --webroot-path /var/www/wayfarer-acme --preferred-profile shortlived --ip-address "$PUBLIC_IPV4"
   ~~~

   An IP certificate is valid for 160 hours, not 90 days. The nginx template reads the
   `fullchain.pem` and `privkey.pem` from `/etc/letsencrypt/live/wayfarer-public/`.
   Verify the automatic renewal timer and configure a deploy hook to reload nginx
   **only after a successful renewal**. Run `nginx -t` and
   `certbot renew --dry-run --run-deploy-hooks` before opening access. Never ship a staging
   certificate or bypass validation.
   [Short-lived certificate rules](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability)
   · [Certbot renewal guide](https://eff-certbot.readthedocs.io/en/stable/using.html#renewal).
2. Render the [guest nginx configuration](nginx/render_guest.py) using
   `python3 deploy/nginx/render_guest.py --public-ip "$PUBLIC_IPV4" --frontend-origin "$VERCEL_ORIGIN"`.
   Install it as `/etc/nginx/conf.d/wayfarer-guest.conf`, run `nginx -t`, and then reload.
   Only `/api/` and `/ws/live` are proxied to the loopback backend, with no cache. Start
   the container on host networking with **no port publishing** and override Uvicorn to bind
   `127.0.0.1:8000`, use proxy headers and trust only `127.0.0.1`. The image's default
   command binds all interfaces and must not be used unchanged with host networking.
   Guest mode serves no static app, docs or metrics. Never log tokens, ticket headers or bodies.
3. In Vercel, import only the intended repository and verify the intended branch. Use Root
   Directory `frontend`, Vite preset, Node.js 24, `npm ci`, `npm run build`, output `dist`.
   Set `VITE_WAYFARER_BACKEND_ORIGIN` to `https://` plus the verified instance IPv4, with no port,
   path, query or credentials. Its value is public and included at build time. Rebuild after
   changing it. No Vercel rewrites, functions or cookies are required. Leave the setting unset
   for normal local same-origin use.
   [Vercel Vite settings](https://vercel.com/docs/frameworks/frontend/vite#environment-variables).
4. Set `HOSTED_GUEST_ENABLED=true` and set `HOSTED_FRONTEND_ORIGIN` to the exact approved
   Vercel HTTPS origin. Use no wildcard or catch-all for deployment URLs. The visitor need not
   sign in or enter a passphrase. Attaching the visible Mission Control allocates a short-lived
   workspace capability
   and mints a one-use WSS ticket; these prove workspace ownership, not identity. Do not put
   these credentials in URLs, logs or frontend build variables. Do not send private workspaces
   or credentials through a CDN/cache. Bound concurrent workspaces, active missions, attempts
   and lifespan. At the proxy, set appropriate connection, request and body limits as another shield.
   The integrated defaults are four workspaces, two active missions, and six attempts per
   workspace (restarts count), with a 30-minute maximum session. Capacity or expiry is shown
   inline in Mission Control with **Try again**, not a separate screen.

## Verify and operate the demo

Run the hosted smoke once against the intended deployment with Python 3.12 and the backend
dependencies installed. It requires normal certificate validation and exact origins. Supply the
active URLs at execution time; no tokens or URLs need to be written to the repository.

~~~sh
python deploy/smoke_hosted.py --frontend-origin "$VERCEL_ORIGIN" --backend-origin "https://$PUBLIC_IPV4" --exercise-live
~~~

Without the flag, it checks only Vercel HTML and backend health. The explicit live option uses
one disposable guest and two synthetic nominal attempts: complete one, stop the other, check
live WSS signals, open the guest archive, fetch replay frames and parse the JSON attachment. It
logs out the synthetic guest on success or failure and does not restart anything. Run only
against the deployment you operate. This check is not browser-rendering QA, a workspace
isolation audit, or proof of hosted restart persistence. Durable restart and export are checked
independently, using the single-app container and its isolated named volume at /data.

1. Record the precise SHA, image ID, Vercel deployment ID, actual origins, credit expiry and
   certificate expiry. From the approved production URL, with no Vercel account signed in,
   confirm Mission Control appears immediately and the first visible page allocates one
   workspace without asking for a sign-in or clicking a demo button. Bring inbound 443 to its intended public
   scope only after the release checks pass from the restricted host route.
2. In two independent browser profiles, check that each can start a mission and see live WSS
   frames and chart updates; finish one, open Replay and export it. The second browser cannot
   read, export, delete, stop or replay the first one's run, even given its ID. Its socket must
   never see the first workspace's live events. Verify correct-Origin preflight, foreign-Origin
   rejection, and that no credential, an expired token or a reused WSS ticket cannot reach
   someone else's data. Health should not show run IDs or data. HTTP, public port 8000, metrics
   and API docs must not serve the application. Verify retirement, expiry or reset makes the
   old workspace unavailable: close one tab, verify its workspace is revoked or expires after
   detaching, and ensure the other profile keeps working. Verify the inline **Try again**
   opens a fresh workspace after expiry, not access to prior recordings. Guest data loss at
   backend restart is expected.
3. **If the instance stops/starts:** an auto-assigned
   [public IPv4 usually changes](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/Stop_Start.html).
   Treat the old address as no longer owned. Don't keep the Vercel production alias pointed to
   it. Issue a new IP certificate for the new address, update nginx, set the new
   `VITE_WAYFARER_BACKEND_ORIGIN`, rebuild and repeat the HTTPS/WSS and isolation tests.
   Existing guest workspaces need not survive. Do not switch to an Elastic IP without separately
   assessing and approving eligibility and cost.
4. If anything exposes guest data or breaks TLS, restrict 443 or take the demo offline first.
   Keep the prior verified image and Vercel build. A
   [Vercel Hobby instant rollback](https://vercel.com/docs/instant-rollback) can restore only
   the immediately previous production build with its old environment values; redeploy instead
   if that build contains an old, no longer owned IPv4. Never copy production guest workspace
   data into a rollback backup. After recovery, verify with two fresh browser profiles.
5. Check Free credits, remaining days and certificate renewal regularly. Notify the owner before
   retirement. Remove public access, then explicitly retire the instance and any retained disk
   resources. Stopping the instance alone does not remove EBS, and normally releases the
   auto-assigned public IPv4. A Vercel build or localhost smoke is not proof of this hosted demo.

For local persistent recordings and backup instructions, see the [local container guide](README.md)
and [operations guide](../docs/operations.md).
