# Portal Music API (Cloudflare Workers)

Worker source: `cloudflare/portal-music-api.js`

## Required Worker settings

Add these as **Secrets** in the Production environment:

- `DBBYTE_ACCESS_KEY_ID`: the DBByte S3 access key ID (the `dbs_...` value).
- `DBBYTE_API_KEY`: the DBByte API key used as the S3 secret access key.

Optional plain text variables:

- `FIREBASE_PROJECT_ID`: `yoshi132-sc`. The Worker falls back to `yoshi132-sc` when this is not set, so it is only needed if the Firebase project changes.
- `ADMIN_UIDS`: comma-separated Firebase Auth UIDs (for example `uid1,uid2`). Users listed here may request deletion of other users' audio objects through `POST /api/delete`, matching the admin delete allowed by the Firestore rules. When unset, only the uploader can delete.

The Worker uses the DBByte S3-compatible endpoint `https://s3.dbbyte.com`, region `auto`, path-style bucket addressing, and the `portal-music` bucket.

## Routes

All API routes except `GET /health` first check that the `Origin` header exactly matches `https://yoshi132-gs.github.io`, and then require a Firebase Authentication ID token:

- `POST /api/upload-url` — JSON: `{ "name": "song.mp3", "contentType": "audio/mpeg", "size": 12345 }`; returns a 15-minute presigned PUT URL and an object key.
- `POST /api/download-url` — JSON: `{ "key": "tracks/<uid>/<filename>" }`; returns a 15-minute presigned GET URL. Any authenticated Portal user can listen.
- `POST /api/delete` — JSON: `{ "key": "tracks/<uid>/<filename>" }`; returns a presigned DELETE URL. The uploader can always request deletion; a user whose UID is listed in `ADMIN_UIDS` can also delete other users' objects.

Audio is uploaded directly from the browser to DBByte, not proxied through the Worker. This keeps large audio bodies out of Worker memory and avoids using the Worker as a media relay.

Track deletion in `portal-music.html` deletes the DBByte object first (via `POST /api/delete`) and only then deletes the Firestore document. If deleting the object fails, the document is kept so the user can retry and no orphaned file is left behind. If the object was deleted but the document deletion fails, retrying the deletion removes the document (deleting a missing object is treated as success).

## Required DBByte bucket CORS

In the DBByte `portal-music` bucket settings, allow this origin:

`https://yoshi132-gs.github.io`

Allow methods: `PUT`, `GET`, `HEAD`, `DELETE`

Allow request headers: `Content-Type`, `Range`

Expose response headers if configurable: `ETag`, `Content-Length`, `Content-Range`, `Accept-Ranges`

Do not make the bucket public merely to enable uploads. Keep it private and use the short-lived presigned URLs.

## Firebase / Firestore

The parent Portal App exposes these same-origin iframe helpers:

- `getPortalMusicIdToken()`
- `createPortalMusicTrack(trackData)`
- `listPortalMusicTracks()`
- `updatePortalMusicTrack(trackId, updates)`
- `deletePortalMusicTrack(trackId)`

Track metadata lives in the `portal_music_tracks` Firestore collection. Add the match block from `cloudflare/firestore-rules-snippet.rules` inside your existing Firestore rules document. It relies on your existing `isSignedIn()` and `isAdmin()` functions. Do not replace the entire existing ruleset with the snippet.

Do not put DBByte secrets in either HTML file.

## Deploying this source

The GitHub commit does not automatically deploy the already-created Cloudflare Worker unless a Git integration has been configured. In the Cloudflare dashboard, open the `portal-music-api` Worker, choose **Edit code**, replace the starter code with the contents of `cloudflare/portal-music-api.js`, and deploy.

Before deploying a change to the signing region (`AWS_REGION`), verify presigned PUT/GET/DELETE against a test object in the bucket, then deploy.

Keep the DBByte bucket private. Configure its CORS settings to allow the GitHub Pages origin and the required S3 methods/headers before testing direct browser uploads.
