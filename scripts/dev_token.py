"""Print a short-lived login token for a user, signed with SUPABASE_JWT_SECRET. LOCAL DEVELOPMENT ONLY.
    python scripts/dev_token.py <user-uuid>
Use it as VITE_DEV_TOKEN in the front end's .env.local to skip the login screen while developing."""
import os
import sys
import time
import uuid

import jwt
from dotenv import load_dotenv

load_dotenv()
if len(sys.argv) != 2:
    sys.exit(__doc__)
secret = os.environ.get("SUPABASE_JWT_SECRET")
if not secret:
    sys.exit("SUPABASE_JWT_SECRET is not set (this only works for projects using the shared-secret signing method)")
user = uuid.UUID(sys.argv[1])
print(jwt.encode({"sub": str(user), "aud": "authenticated", "exp": int(time.time()) + 12 * 3600, "email": "dev@example.com"}, secret, algorithm="HS256"))
