import base64
import json
import sys
from contextlib import closing
from pathlib import Path

from autonavlog.local import LocalApplication

if __name__ == "__main__":
    for line in sys.stdin.buffer:
        try:
            request = json.loads(base64.b64decode(line))
            with closing(LocalApplication(Path("data"))) as app:
                result = app.dispatch(request["operation"], request["payload"])
        except Exception:
            result = None
        print(json.dumps(result), flush=True)
