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
