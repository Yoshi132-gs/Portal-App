# Portal Music API (Cloudflare Workers)

Worker source: `cloudflare/portal-music-api.js`

## Required Worker settings

Add these as **Secrets** in the Production environment:

- `DBBYTE_ACCESS_KEY_ID`: the DBByte S3 access key ID (the `dbs_...` value).
- `DBBYTE_API_KEY`: the DBByte API key used as the S3 secret access key.

Add this as a plain text variable:

- `FIREBASE_PROJECT_ID`: `yoshi132-sc`

The Worker uses the DBByte S3-compatible endpoint `https://s3.dbbyte.com`, region `auto`, path-style bucket addressing, and the `portal-music` bucket.

## Routes

All API routes except `GET /health` require a Firebase Authentication ID token:

- `POST /api/upload-url` — JSON: `{ "name": "song.mp3", "contentType": "audio/mpeg", "size": 12345 }`; returns a 15-minute presigned PUT URL and an object key.
- `POST /api/download-url` — JSON: `{ "key": "tracks/<uid>/<filename>" }`; returns a 15-minute presigned GET URL. Any authenticated Portal user can listen.
- `POST /api/delete` — JSON: `{ "key": "tracks/<your-uid>/<filename>" }`; returns a presigned DELETE URL. Only the uploader can request deletion.

Audio is uploaded directly from the browser to DBByte, not proxied through the Worker. This keeps large audio bodies out of Worker memory and avoids using the Worker as a media relay.

## Required DBByte bucket CORS

In the DBByte `portal-music` bucket settings, allow this origin:

`https://yoshi132-gs.github.io`

Allow methods: `PUT`, `GET`, `HEAD`, `DELETE`

Allow request headers: `Content-Type`, `Range`

Expose response headers if configurable: `ETag`, `Content-Length`, `Content-Range`, `Accept-Ranges`

Do not make the bucket public merely to enable uploads. Keep it private and use the short-lived presigned URLs.

## Important integration note

The parent Portal App currently exposes `currentUserUid`, but the music iframe still needs a safe way to obtain the Firebase ID token. The next integration change should expose a narrow parent function that returns `currentUser.getIdToken()` only while signed in, and the music page should call it. Do not put DBByte secrets in either HTML file.

The Firestore collection for track metadata and its security rules must also be added before the complete upload UI can work. Suggested collection: `portal_music_tracks`.


## Firebase / Firestore

The parent Portal App now exposes these same-origin iframe helpers:

- `getPortalMusicIdToken()`
- `createPortalMusicTrack(trackData)`
- `listPortalMusicTracks()`
- `deletePortalMusicTrack(trackId)`

Before enabling the upload UI, add the match block from `cloudflare/firestore-rules-snippet.rules` inside your existing Firestore rules document. It relies on your existing `isSignedIn()` and `isAdmin()` functions. Do not replace the entire existing ruleset with the snippet.

## Deploying this source

The GitHub commit does not automatically deploy the already-created Cloudflare Worker unless a Git integration has been configured. In the Cloudflare dashboard, open the `portal-music-api` Worker, choose **Edit code**, replace the starter code with the contents of `cloudflare/portal-music-api.js`, and deploy.

The Worker uses the project ID fallback `yoshi132-sc`. If you prefer explicit configuration, add a plain-text Production variable named `FIREBASE_PROJECT_ID` with value `yoshi132-sc`.

Keep the DBByte bucket private. Configure its CORS settings to allow the GitHub Pages origin and the required S3 methods/headers before testing direct browser uploads.
