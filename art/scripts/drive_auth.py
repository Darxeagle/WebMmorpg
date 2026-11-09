"""One-time OAuth authorization for uploading to the user's own Google Drive.

Run this once: it opens a browser window for you to sign in and approve
access, then saves a reusable token to art/creds/oauth_token.json.
After that, upload_to_drive.py works without any further browser prompts
(it auto-refreshes the token).

Usage: python drive_auth.py
"""
import os
from google_auth_oauthlib.flow import InstalledAppFlow

CREDS_DIR = os.path.join(os.path.dirname(__file__), "..", "creds")
CLIENT_SECRET_PATH = os.path.join(CREDS_DIR, "oauth_client.json")
TOKEN_PATH = os.path.join(CREDS_DIR, "oauth_token.json")
SCOPES = ["https://www.googleapis.com/auth/drive.file"]


def main():
    flow = InstalledAppFlow.from_client_secrets_file(CLIENT_SECRET_PATH, SCOPES)
    creds = flow.run_local_server(port=0)
    with open(TOKEN_PATH, "w") as f:
        f.write(creds.to_json())
    print(f"Saved token to {TOKEN_PATH}")


if __name__ == "__main__":
    main()
