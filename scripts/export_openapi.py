"""Write the API description (OpenAPI) so the front end can generate its types from the REAL backend.
    python scripts/export_openapi.py ../frontend/openapi.json
Needs no database and no real secrets: it only reads the route definitions."""
import json
import os
import sys

from cryptography.fernet import Fernet

os.environ.setdefault("DATABASE_URL", "postgresql://x:x@127.0.0.1:1/x")
os.environ.setdefault("SUPABASE_JWT_SECRET", "schema-export-only")
os.environ.setdefault("ENCRYPTION_KEY", Fernet.generate_key().decode())
os.environ.setdefault("STATE_SIGNING_KEY", "x" * 48)
os.environ["ENVIRONMENT"] = "development"

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app.main import create_app  # noqa: E402

out = sys.argv[1] if len(sys.argv) > 1 else "openapi.json"
with open(out, "w") as f:
    json.dump(create_app().openapi(), f, indent=1, sort_keys=True)
print(f"wrote {out}")
