# YouTube channel publishing integration

This integration is being added to BROKER-1 as a controlled publisher for the WHAT IF UNIVERSE channel.

## Current implementation boundary

- The YouTube API client helpers support Google OAuth authorization-code exchange with PKCE, token refresh, AES-256-GCM token encryption, and resumable video upload.
- Authenticated API routes now expose `GET /api/v1/youtube/connect`, the Google callback at `GET /api/v1/youtube/oauth/callback`, `GET /api/v1/youtube/status`, and `DELETE /api/v1/youtube/disconnect`.
- OAuth state is one-time, short-lived, and PKCE-bound. Encrypted credentials are stored on the owning user record; API responses never return token material.
- Video upload is currently implemented as a library helper, not yet exposed as an API route. No channel is connected until the owner completes Google consent on a deployed instance.
- The first channel creation must be completed by the channel owner in YouTube. The Data API cannot create a brand-new YouTube channel for a user.
- Uploads default to private. Public publishing must be an explicit, authenticated action after review.

## Google Cloud setup (owner action)

1. Create or select a Google Cloud project for WHAT IF UNIVERSE.
2. Enable YouTube Data API v3.
3. Configure the OAuth consent screen and create an OAuth Web Client.
4. Register the exact callback URL of the deployed BROKER API as an authorized redirect URI.
5. Store these values only in deployment secrets:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `GOOGLE_REDIRECT_URI`
   - `YOUTUBE_TOKEN_ENCRYPTION_KEY` (32 cryptographically random bytes encoded as base64)
6. Complete Google consent from the channel owner's account. Never share passwords, client secrets, access tokens, or refresh tokens in chat or commit them to Git.

## Required API scopes

- `https://www.googleapis.com/auth/youtube.upload`
- `https://www.googleapis.com/auth/youtube.readonly`

## Security and launch gates

Before production rollout, move short-lived OAuth state/PKCE records to a shared persistent store for multi-instance deployments, add Google token revocation on disconnect, rate-limit the callback and connect routes, and add end-to-end tests for CSRF, token expiry, and cross-account access. The current callback state store is process-local and is suitable only for a single API instance. Keep the refresh token encrypted at rest and never return it from API responses.

Before enabling public publishing, implement a review/approval state, thumbnail upload, upload status polling, retry/idempotency handling, and clear disclosure checks for synthetic/altered content where applicable. The upload helper currently accepts a privacy status, but production API routes should enforce private-by-default and a separate owner approval for public.

## WHAT IF UNIVERSE launch sequence

1. Owner creates the channel and applies the approved brand identity.
2. Owner completes Google OAuth consent.
3. BROKER verifies the connected channel identity and records its channel ID.
4. Prepare and review the first video: **What If the Sun Disappeared for 24 Hours?**
5. Upload privately, verify processing and metadata, then publish after owner approval.
