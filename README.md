# Grand Health Storage

Production-oriented React frontend for Grand Health Institute's private AWS file workspace. It integrates with the existing Cognito user pool, API Gateway, Lambda, and private S3 bucket; it does not create or replace any AWS infrastructure.

## What is included

- Cognito OAuth 2.0 Authorization Code Flow with PKCE through `oidc-client-ts`
- Session restoration, access-token expiry handling, protected routes, and Cognito group permissions
- Paginated file/folder listing with TanStack Query caching and abortable requests
- Grid and list views, breadcrumbs, folder-wide search and sorting, file filters, numbered pages, and details panel
- Direct-to-S3 uploads using presigned URLs, exact `application/octet-stream` content type, progress, cancel, retry, and 100 MB validation
- Secure downloads based on backend-provided object keys and short-lived presigned URLs
- Fullscreen universal previews for images, PDF, DOC/DOCX, XLS/XLSX/CSV, text/code/JSON/Markdown, video, and audio
- Permission-aware file editing: native text/code/JSON/Markdown and spreadsheet editors, plus a download/edit/re-upload workflow for every binary format
- Same-file editing with an explicit overwrite confirmation, optional immediate download, and duplicate-key protection
- Lazy preview renderer chunks, PDF page-at-a-time rendering, virtualized spreadsheet/code rows, keyboard navigation, zoom, rotation, and fullscreen controls
- Dashboard metrics explicitly scoped to currently loaded API results
- Admin, profile, settings, light/dark/system themes, skeletons, empty states, and responsive navigation
- Automated tests for permissions, validation, navigation, API errors, pagination, upload/download URL requests, OAuth callback detection, and route protection

## Requirements

- Node.js version compatible with Vite 8
- Existing AWS resources described in the project brief
- The real Cognito hosted UI domain for the `GrandHealthStorage` app client

## Local setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env`.
3. Fill in `VITE_COGNITO_DOMAIN` with the real Cognito domain. Do not add a client secret, AWS access key, secret key, password, token, or S3 public URL.
4. Confirm the Cognito app client allows these development URLs:

   - Callback: `http://localhost:5173/`
   - Sign-out: `http://localhost:5173/`

5. Start the application:

   ```bash
   npm run dev
   ```

The current Cognito setup returns the authorization code to `/`. `AuthProvider` detects `code` and `state`, completes the callback, validates the OIDC state through the library, then removes OAuth parameters from browser history.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `VITE_APP_NAME` | Product display name |
| `VITE_AWS_REGION` | Cognito region (`us-east-2`) |
| `VITE_COGNITO_USER_POOL_ID` | Existing user pool ID |
| `VITE_COGNITO_CLIENT_ID` | Public app client ID; no client secret |
| `VITE_COGNITO_SCOPES` | OAuth scopes enabled on the app client; defaults to `openid email` |
| `VITE_COGNITO_DOMAIN` | Real Cognito managed-login domain; intentionally blank in the example |
| `VITE_COGNITO_REDIRECT_URI` | Registered OAuth callback URI |
| `VITE_COGNITO_LOGOUT_URI` | Registered post-logout URI |
| `VITE_API_BASE_URL` | Existing HTTP API Gateway base URL |
| `VITE_GOOGLE_WORKSPACE_ENABLED` | Optional UI gate; requires a separately deployed Google OAuth backend and Google file metadata |

Vite exposes `VITE_*` values to the browser. Never place secrets in these variables.

## Authentication and session security

The app uses the Cognito **access token** for `Authorization: Bearer ...` API calls. The ID token is used only for identity display and group claims. OIDC state, PKCE verifier, and the resulting user session use browser `sessionStorage`, never `localStorage`; this limits persistence to the current tab/session but does not make browser-readable tokens immune to an XSS compromise.

For stronger production isolation, add a backend-for-frontend that stores the session in `Secure`, `HttpOnly`, `SameSite` cookies and proxies authorized API requests. That enhancement requires backend work and is intentionally not simulated here.

Frontend role checks improve the interface only. API Gateway/Lambda must continue enforcing every authorization decision, especially destructive file and folder deletion.

## API contract

Only these existing endpoints are called:

- `GET /files?folder=&cursor=&limit=`
- `POST /files/upload-url`
- `POST /files/download-url`
- `DELETE /files` with `{ "key": "..." }` (Admin only)
- `DELETE /folders` with `{ "folder": "..." }` (Admin only)

The preview system deliberately reuses `POST /files/download-url`. It requests a fresh URL each time a preview opens, cancels stale requests when the user closes or changes files, and never stores or logs the signed URL. A separate `/files/preview-url` route is not required for the working browser renderers.

The frontend never sends file bytes through API Gateway. It requests an upload URL and then performs an S3 `PUT` without the Cognito authorization header. Download URLs are used immediately and are not persisted.

My Files shows the first storage batch as soon as it arrives and follows the remaining cursors in the background. The file and subfolder counts become final when the listing finishes. Its numbered pages show 500 files by default, with 1,000, 5,000, and 10,000 available. The browser requests up to 1,000 entries per API call.

Saving edits calls `POST /files/upload-url` with `{ replaceKey, filename, folder, size, expectedETag }`. The exact key from the file listing goes in `replaceKey`, including any stored ID, spaces, and nested folder names. The editor sends `expectedETag` when the downloaded object exposes its version. The Lambda returns `{ url, key, expiresIn, ifMatch }` for a conditional PUT to the same key. Ordinary uploads omit `replaceKey` and continue through the new-file branch.

Run `npm run package:lambda` to generate `dist-lambda/grandhealth-storage-api.zip`. In the existing `grandhealth-storage-api` Lambda, select **Code → Upload from → .zip file**, upload that archive, and save. The archive contains the bundled `index.mjs` at its root. Set the handler to `index.handler` and retain the configured `BUCKET_NAME`, region, IAM role, and API Gateway integration. [AWS Lambda ZIP deployment](https://docs.aws.amazon.com/lambda/latest/dg/nodejs-package.html)

If `GET /files` still returns 500, check the function’s CloudWatch log for the latest invocation. A handler import error points to the ZIP layout or handler setting. Missing `BUCKET_NAME`, S3 authorization failures, and a region mismatch are reported separately by the file listing. For an API Gateway 500 with no corresponding Lambda invocation, inspect the HTTP API stage’s integration error log. [AWS HTTP API troubleshooting](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-troubleshooting-lambda.html)

The presign binds the original key, current ETag, content type, and byte length. Allow `If-Match` on S3 CORS requests and expose `ETag` on responses. Deploy the Lambda integration and the S3 CORS update before releasing the frontend. In staging, open a synthetic file in two editors, save in one, and confirm the other receives a conflict and offers a local download. Confirm the listing still shows one object at the original key. Then check a regular upload still creates a new object and a read-only user cannot save edits.

Folder query values are relative to the `company/` root. S3 keys returned by the API are preserved exactly for downloads.

Folder creation uses the same authorized upload flow: the frontend stores a small `.folder` marker inside the requested prefix, then hides that reserved marker from file lists and dashboard totals. This allows empty S3 prefixes to remain visible without making the bucket public or requiring a separate API route. The backend must permit the reserved marker filename and safe folder names containing spaces.

Upload names may contain spaces and common punctuation. The client rejects control characters and `\\ / : * ? " < > |` so a filename cannot alter the object path or cause common cross-platform filename problems. The Lambda must validate the same boundary instead of restricting names to ASCII letters and underscores.

## Commands

```bash
npm run dev      # local development
npm run lint     # Oxlint
npm test         # Vitest suite
npm run build    # production bundle
npm run preview  # serve the production bundle locally
```

## Deployment checklist

- Add the exact production callback and logout URLs to the Cognito app client.
- Set the production `VITE_COGNITO_DOMAIN`, redirect/logout URIs, and API base URL in the deployment environment.
- Serve only over HTTPS.
- Configure a restrictive Content Security Policy at the hosting layer, including only the Cognito domain, API Gateway host, and required presigned S3 origins.
- Confirm API Gateway CORS allows the production origin plus `GET`, `POST`, `DELETE`, and `OPTIONS` with the `Authorization` and `Content-Type` headers.
- If a direct visit to `/files/` returns a hosting 404, configure an Amplify `200` rewrite from `</^[^.]+$/>` to `/index.html` for the frontend routes. [Amplify SPA rewrites](https://docs.aws.amazon.com/amplify/hosting/userguide/redirect-rewrite-examples.html#redirects-for-single-page-web-apps-spa)
- Confirm S3 CORS permits presigned `PUT` uploads from the production origin with `Content-Type: application/octet-stream`.
- Confirm S3 CORS permits private preview `GET`, `HEAD`, and range requests from the production origin.
- Re-run `npm run lint`, `npm test`, and `npm run build` in CI.

## Current backend limitations

The interface intentionally does not fabricate unsupported functions. These require real, authorized backend endpoints:

- Rename or move files and folders
- External sharing and version history
- Global/server-side search
- Creating or changing Cognito users and groups
- Storage analytics and storage access audit logs
- Multipart uploads and files larger than 100 MB

## Future backend enhancements

1. Add a backend-for-frontend for HttpOnly-cookie sessions.
2. Add server-side search, storage summary metrics, and an auditable activity feed.
3. Add multipart upload endpoints for large files with resume support.
4. Add separately authorized endpoints for rename, move, and user administration.
5. Add an organization-controlled document conversion pipeline for PPT/PPTX and pixel-identical legacy DOC previews.
6. Add an atomic file-version endpoint so edited copies can be promoted to the current version without a delete-and-upload race.

## Employee directory and task records

Open **Administration → Employees** as a Cognito `Admin`. The directory lists members of the Cognito `Employee` group and uses their Cognito profiles. Select an employee to assign tasks, review their status and completion notes, or open the activity log. Employees use **My Tasks** to start and complete their own assignments and record contributions. Accounts in both groups can use both pages.

The activity log includes task assignments, starts, completions, and employee-entered contributions recorded after deployment. Employee records are stored separately from S3 files.

### AWS setup

1. In the Lambda's AWS Region, create a DynamoDB table with string partition key `pk` and string sort key `sk`. For example, run `aws dynamodb create-table --table-name GrandHealthEmployeeWork --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE --billing-mode PAY_PER_REQUEST` with the workspace's AWS profile and region.
2. On the existing storage Lambda, set `EMPLOYEE_TABLE_NAME` to the table name and `COGNITO_USER_POOL_ID` to the existing workspace Cognito pool ID. Keep the existing storage environment variables.
3. Extend the Lambda execution role with `dynamodb:GetItem`, `dynamodb:Query`, `dynamodb:PutItem`, and `dynamodb:UpdateItem` on this table ARN. Grant `cognito-idp:ListUsersInGroup`, `cognito-idp:AdminGetUser`, and `cognito-idp:AdminListGroupsForUser` on the existing user pool ARN. Assignment and status changes update the task, counts, and activity in a single DynamoDB transaction. [AWS transaction permissions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html) · [Cognito employee group listing](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_ListUsersInGroup.html)
4. Build the Lambda bundle with `npm run build:lambda` and deploy `backend/index.mjs` to the existing `index.handler` function. Add the routes below to the existing API Gateway HTTP API, using the same Lambda integration and Cognito JWT authorizer as the storage routes. Allow `GET`, `POST`, and the existing authorization and content-type request headers in API Gateway CORS for the frontend origin.
5. Deploy the frontend. With test users in staging, verify that an administrator can assign a task, its employee can start and complete it, and the admin record shows the timestamps, completion note, and any submitted contribution.

| Method | Route | Access |
| --- | --- | --- |
| GET | `/admin/employees` | Admin |
| GET | `/admin/employee` | Admin |
| POST | `/admin/employee/tasks` | Admin |
| GET | `/my-tasks` | Employee |
| POST | `/my-tasks/status` | Employee |
| POST | `/my-tasks/contributions` | Employee |

## Universal file previews

### Fully working with the existing API

| Format | Renderer and behavior |
| --- | --- |
| JPG, JPEG, PNG, WEBP, GIF, BMP, SVG | Native image element with fit, original size, zoom, rotation, pan/scroll, fullscreen, and previous/next navigation. SVG is loaded as an image resource; raw SVG markup is never injected. |
| PDF | `react-pdf`/PDF.js with one page rendered at a time, selectable text, page navigation, current-page search, zoom, fit controls, and a Vite-compatible worker. |
| DOCX | Self-hosted Silurus OOXML viewer with paginated canvas rendering, embedded charts and images, page navigation, zoom, and search. |
| Legacy DOC | A local reading view opens recovered content while the browser converts Word 97–2003 files to DOCX for full page layout. The reading view stays available if DOCX conversion fails. ZIP-based DOCX files with a `.doc` extension use the DOCX path directly. |
| XLSX, XLS, CSV | SheetJS read-only parsing with worksheet tabs, row/column headers, formatted display values, search, and virtualized rows. Formulas, macros, and external links are not executed. |
| TXT, JSON, XML, MD, LOG, JS/JSX, TS/TSX, CSS, HTML, SQL, PY, JAVA, YAML and similar text | UTF-8 read-only viewer with line numbers, virtualized rows, syntax highlighting, search, wrap toggle, and copy. JSON is formatted when valid. Markdown uses safe React rendering, skips raw HTML, and does not load embedded remote images. |
| MP4, WEBM, OGV | Native streaming video with metadata preloading, seek, volume, fullscreen, and speed selection. Codec support still depends on the browser. |
| MP3, WAV, OGG/OGA, M4A, AAC, FLAC | Native audio with seek, volume, duration, and speed selection where the browser supports the codec. |

Double-clicking a grid card or list row opens preview. Single click still selects the file. Preview is also available in each file actions menu and the details panel. While the viewer is open, `Escape` closes it, left/right move through the current visible file collection, and plus/minus change zoom where applicable. Keyboard navigation ignores text inputs and native media controls.

### File editing

Users with upload permission see **Edit** in the preview header. Read-only users do not.

- **Edit** on a DOCX offers native Microsoft Word editing on Windows. The Windows setup below enables saving in Word and syncing back to the existing cloud object. The download and revised-file upload workflow is available on other devices and for legacy DOC files.
- **Edit in browser** opens the optional editor with formatting, tables, lists, images, find/replace, and DOCX export. This editor can simplify complex Word formatting, charts, and tracked changes. Saving a legacy DOC without browser edits uses the DOCX from the original LibreOffice conversion.
- In **My Files**, an administrator can use **Convert DOC files** for the current folder, select specific DOCs, or use **Convert DOC files in subfolders**. Start the recursive conversion from the root to include the entire workspace. Review the inventory before confirming. Conversion runs locally while the browser tab stays open and reports files that need review or retry. A conflicting DOCX is left in place along with its source DOC.
- Text, code, JSON, Markdown, configuration, and similar UTF-8 files use the full-screen source editor. Invalid JSON is blocked from saving.
- XLSX, XLS, and CSV use an editable, virtualized worksheet grid. Editing a formula cell intentionally replaces that formula with the entered value; complex formatting and macros may not round-trip exactly.
- PDF, PowerPoint, images, audio, video, archives, and unknown formats use the native-app workflow. It is also available when a browser editor cannot open a document.
- Revised files are limited to 100 MB. **Save & download** also downloads the saved format. Closing with unsaved changes requires confirmation.

The browser renders the DOCX directly with a background worker. The viewer supports embedded tables, charts, and images. Open the file in Microsoft Word to check documents with complex layout, linked content, older embedded objects, or missing fonts. Embedding Microsoft 365 for the web against private storage requires an approved WOPI integration. [Silurus DOCX viewer](https://ooxml.silurus.dev/docx/) · [Microsoft WOPI integration requirements](https://learn.microsoft.com/en-us/microsoft-365/cloud-storage-partner-program/online/overview)

#### Windows Word setup

1. Use Chrome or Edge on a Windows workstation with Microsoft Word installed. Open a DOCX, click **Edit**, and download the Windows launcher. Install it once for your Windows account using `Install-GhiWordLauncher.ps1` under your organization's PowerShell policy. The installer displays the `%LOCALAPPDATA%\Grand Health Word` working folder.
2. Click **Prepare Word session**, select that working folder, and click **Open in Microsoft Word**. The launcher receives only a generated identifier. The dashboard keeps the sign-in and cloud upload URLs in the browser.
3. Leave the dashboard tab open, then use Word's regular **Save** command. The dashboard sends the revised bytes to the same S3 object, with a version check to protect concurrent changes. Wait for the cloud confirmation. **Sync now** can retry a failed upload. If a cloud conflict is reported, keep local edits and reopen the latest version before reconciling them.
4. Close the document in Word and click **Finish after closing Word** to verify the last cloud save and remove the working file. Closing or refreshing the tab ends automatic sync and can leave the working file on the workstation.

Make sure the live Lambda supports the existing same-key replacement and DOCX upgrade routes. S3 must expose `ETag` on GET and PUT and allow `If-Match` on PUT for native Word sync. Your hosting build must include `dist/word-desktop/Install-GhiWordLauncher.ps1` as a downloadable static file.

Deploy the updated `backend/index.mjs` and frontend together for DOCX upgrades. The Lambda stages the upload in `company/.ghs-word-staging/`, verifies the DOCX copy, and conditionally deletes the matching legacy revision. If the final step returns a retry message, retry **Save changes** in the same editor so it can resume the operation. The reserved staging prefix uses the existing `company/*` IAM permissions. A bucket lifecycle rule for this prefix can expire uploads left behind by an interrupted browser session. [Amazon S3 conditional copy](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CopyObject.html) · [Amazon S3 conditional delete](https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObject.html)

Legacy Word editing needs a cross-origin-isolated page. Vite and the Amplify repository's `customHttp.yml` set the required response headers. For other hosts, serve `dist/word-converter/` with `dist` and set `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Private media requests continue to use the configured S3 CORS rules.

Client-side parsing limits are intentionally conservative:

- Text/code: 5 MB
- XLS/XLSX/CSV: 25 MB
- DOCX: 50 MB
- Legacy DOC: 50 MB

Images, video, and audio use the signed URL directly instead of loading the complete file into JavaScript memory. PDFs are page-at-a-time. Files above a parser limit remain downloadable.

### Backend-dependent formats and limitations

- **PPT/PPTX:** needs a trusted conversion worker that produces PDF or slide images. Do not send private S3 documents to public Office/Google viewers. A production design should enqueue a conversion job, run LibreOffice or another pinned converter in an organization-controlled container runtime, write derived previews to a private preview prefix, and return a short-lived URL through an authorized API.
- **Legacy DOC limitations:** password-protected, damaged, very old Word 6/95, and unusually complex documents may require opening the original in Microsoft Word and saving a DOCX there. The dashboard keeps a source DOC when conversion or cloud verification fails.
- **Google Docs, Sheets, and Slides:** needs separate Google OAuth endpoints, read-only Google Drive scopes, server-side encrypted refresh-token storage, an explicit Cognito-to-Google account link, and Google file metadata in the listing response. The optional UI never reuses Cognito tokens or stores Google tokens in browser storage.

### Required S3 CORS

Apply CORS to the bucket actually configured on `grandhealth-storage-api`. The original application configuration referenced `grandhealthinstitute`, while the later preview brief referenced `grandhealthinstitute01`; the frontend intentionally hardcodes neither value. Verify the Lambda environment before applying this configuration.

Replace the production example origin with the exact deployed HTTPS origin:

```json
[
  {
    "AllowedHeaders": [
      "Content-Type",
      "If-Match",
      "Range"
    ],
    "AllowedMethods": [
      "GET",
      "HEAD",
      "PUT"
    ],
    "AllowedOrigins": [
      "http://localhost:5173",
      "https://storage.example.com"
    ],
    "ExposeHeaders": [
      "Accept-Ranges",
      "Content-Length",
      "Content-Range",
      "ETag"
    ],
    "MaxAgeSeconds": 3000
  }
]
```

In the AWS Console: open S3, select the private bucket, choose **Permissions**, edit **Cross-origin resource sharing (CORS)**, paste the reviewed configuration, replace the example production origin, and save. Do not use `*` as a production origin. Keep the bucket's public-access block enabled.

### Required Lambda IAM

Preview reuses `GetObject`, so no new object permission is required when downloads already work. The Lambda execution role needs the bucket-level and object-level permissions below, using the bucket that is actually configured:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::YOUR_BUCKET",
      "Condition": {
        "StringLike": {
          "s3:prefix": ["company", "company/*"]
        }
      }
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": "arn:aws:s3:::YOUR_BUCKET/company/*"
    }
  ]
}
```

The Lambda must continue validating keys, Cognito groups, and resource ownership before signing a URL. A `company/` prefix check alone is not a complete authorization boundary. If objects use a customer-managed KMS key, add only the corresponding KMS permissions required by the operation and key policy.

### Security and operational notes

- Signed URLs expire and are bearer credentials. They are kept in component memory only and are discarded on close.
- Closing the viewer or changing files aborts pending API and content fetches.
- HTML and uploaded JavaScript are displayed as inert code and never executed.
- Spreadsheet formulas and macros are not evaluated.
- Remote images in Markdown are omitted to avoid unintended third-party requests.
- If a preview fails with a CORS message, verify `GET`/`HEAD`, the exact frontend origin, and response headers on the S3 bucket.

Do not expose the S3 bucket publicly or add AWS credentials to the browser to implement any future feature.
