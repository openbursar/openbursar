// In-process stand-in for the Worker's /api/mcp route, without authentication (see tests/unit/auth for that).
import { buildServer } from "../../lib/mcp";
import { serveMcp } from "../../src/mcp-endpoint";

export const POST = (req: Request) => serveMcp(req, buildServer);
export const GET = POST;
export const DELETE = POST;
