"""Upload a local file to Google Drive (drive.file scope) and make it
publicly readable via link, printing both the normal Drive share link and
the resolved lh3.googleusercontent.com embed URL Sheets' =IMAGE() needs.

The embed URL carries no size suffix — lh3.googleusercontent.com/d/<id> alone already returns real
image bytes with no redirect (confirmed via curl), same as the old "=w200" form, but at full original
resolution instead of being silently downscaled to 200px wide. See LESSONS.md.

Usage: python upload_to_drive.py <file_path> [--folder-id FOLDER_ID]
"""
import argparse
import os
import sys

from google.oauth2.credentials import Credentials
from google.auth.transport.requests import Request
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload

CREDS_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "creds")
TOKEN_PATH = os.path.join(CREDS_DIR, "oauth_token.json")
CLIENT_PATH = os.path.join(CREDS_DIR, "oauth_client.json")
SCOPES = ["https://www.googleapis.com/auth/drive.file"]


def get_credentials():
    creds = Credentials.from_authorized_user_file(TOKEN_PATH, SCOPES)
    if creds and creds.expired and creds.refresh_token:
        creds.refresh(Request())
        with open(TOKEN_PATH, "w") as f:
            f.write(creds.to_json())
    return creds


def upload(file_path, folder_id=None):
    creds = get_credentials()
    service = build("drive", "v3", credentials=creds)

    metadata = {"name": os.path.basename(file_path)}
    if folder_id:
        metadata["parents"] = [folder_id]

    media = MediaFileUpload(file_path, resumable=False)
    f = service.files().create(body=metadata, media_body=media, fields="id").execute()
    file_id = f["id"]

    service.permissions().create(
        fileId=file_id, body={"role": "reader", "type": "anyone"}
    ).execute()

    share_link = f"https://drive.google.com/file/d/{file_id}/view"
    embed_url = f"https://lh3.googleusercontent.com/d/{file_id}"
    return file_id, share_link, embed_url


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("file_path")
    ap.add_argument("--folder-id", default=None)
    args = ap.parse_args()

    if not os.path.isfile(args.file_path):
        print(f"ERROR: file not found: {args.file_path}", file=sys.stderr)
        sys.exit(1)

    file_id, share_link, embed_url = upload(args.file_path, args.folder_id)
    print(f"file_id={file_id}")
    print(f"share_link={share_link}")
    print(f"embed_url={embed_url}")
