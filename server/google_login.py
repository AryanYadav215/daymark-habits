"""Google OpenID Connect server flow. The browser only sees a Daymark session."""

from base64 import urlsafe_b64encode
from hashlib import sha256
from hmac import compare_digest
import json
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .email_auth import email_address

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"


def verified_google_email(claims):
    email = email_address(claims.get("email"))
    if not email or claims.get("email_verified") is not True:
        return None
    # Google only vouches for current ownership of Gmail and Google Workspace addresses.
    address = email.lower()
    hosted_domain = claims.get("hd")
    if address.endswith("@gmail.com") or (isinstance(hosted_domain, str) and hosted_domain):
        return address
    return None


class RejectRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class GoogleLogin:
    def __init__(self, origin, client_id, secret):
        if not origin.startswith("https://"):
            raise ValueError("Google sign-in requires an HTTPS origin.")
        self.redirect = origin + "/api/v1/google/callback"
        self.client_id = client_id
        self.secret = secret

    def authorization_url(self, state, nonce, verifier):
        digest = sha256(verifier.encode("ascii")).digest()
        challenge = urlsafe_b64encode(digest).decode("ascii").rstrip("=")
        params = {
            "client_id": self.client_id,
            "redirect_uri": self.redirect,
            "response_type": "code",
            "scope": "openid email",
            "state": state,
            "nonce": nonce,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "prompt": "select_account",
        }
        return AUTH_URL + "?" + urlencode(params)

    def identity(self, code, nonce, verifier):
        from google.auth.transport.requests import Request as GoogleRequest
        from google.oauth2.id_token import verify_oauth2_token

        body = urlencode({
            "code": code,
            "client_id": self.client_id,
            "client_secret": self.secret,
            "redirect_uri": self.redirect,
            "grant_type": "authorization_code",
            "code_verifier": verifier,
        }).encode("ascii")
        request = Request(TOKEN_URL, body, {"Content-Type": "application/x-www-form-urlencoded"})
        with build_opener(RejectRedirect()).open(request, timeout=8) as response:
            token = json.loads(response.read(32768))["id_token"]

        def transport(url, method="GET", body=None, headers=None, **_kwargs):
            return GoogleRequest()(url, method=method, body=body, headers=headers, timeout=8)

        claims = verify_oauth2_token(token, transport, audience=self.client_id)
        received_nonce = claims.get("nonce")
        subject = claims.get("sub")
        if (claims.get("aud") != self.client_id or claims.get("azp", self.client_id) != self.client_id
                or not isinstance(received_nonce, str) or not received_nonce.isascii()
                or not compare_digest(received_nonce, nonce)
                or not isinstance(subject, str) or not 1 <= len(subject) <= 255):
            raise ValueError("Google did not return a valid identity.")
        return subject, verified_google_email(claims)
