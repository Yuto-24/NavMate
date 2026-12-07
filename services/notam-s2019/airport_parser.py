"""Isolated Python Worker. Exposed only through a Cloudflare service binding."""
from urllib.parse import urlsplit
from workers import Response, WorkerEntrypoint
from airport_parser_core import parse_airport

class Default(WorkerEntrypoint):
    async def fetch(self, request):
        if request.method != "POST" or urlsplit(request.url).path != "/normalize":
            return Response.json({"kind": "failed"}, status=404)
        try:
            body = await request.json()
            result = parse_airport(body["data"], body["airport"], body["startUtc"], body["endUtc"])
        except (TypeError, ValueError, KeyError, RecursionError):
            return Response.json({"kind": "failed"}, status=400)
        return Response.json(result, headers={"Cache-Control": "no-store"})
