import * as http from "http";
import * as https from "https";
import { XoCredentials } from "./credentials";

// A client of the REST API of Xen Orchestra (/rest/v0), with a token: its user, its tokens. A
// module of the programs of src/xo/ (only the modules of Node and of this directory). A token is
// a credential: never in an error nor a log; the id of a listed token is the token itself,
// compared and never kept.

// A GET to Xen Orchestra with a token: its status and its body
export type XoGet = (
  url: string,
  token: string,
  insecure: boolean
) => Promise<{ readonly status: number; readonly body: string }>;

export const REQUEST_TIMEOUT_MS = 30_000;

// One GET, its redirection not followed
function getOnce(
  url: URL,
  token: string,
  insecure: boolean
): Promise<{ status: number; body: string; location?: string }> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "http:" ? http : https).get(
      url,
      {
        headers: { Cookie: `authenticationToken=${token}`, Accept: "application/json" },
        rejectUnauthorized: !insecure,
        timeout: REQUEST_TIMEOUT_MS
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body, location: res.headers.location })
        );
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error(`no answer after ${REQUEST_TIMEOUT_MS} ms`)));
    req.on("error", reject);
  });
}

// The token in its cookie, as the clients of Xen Orchestra send it; the certificate checked
// unless the Secret says insecure, as its consumers do. The redirections of the same origin
// followed (/rest/v0/users/me answers 307 to /rest/v0/users/<id>), never another one: the
// token would go with it
export const xoGet: XoGet = async (url, token, insecure) => {
  let current = new URL(url);
  for (let hops = 0; hops < 5; hops++) {
    const res = await getOnce(current, token, insecure);
    if (res.status < 300 || res.status >= 400 || !res.location) {
      return { status: res.status, body: res.body };
    }
    const next = new URL(res.location, current);
    if (next.origin !== current.origin) {
      throw new Error(`${current.pathname} redirects to another origin (${next.origin})`);
    }
    current = next;
  }
  throw new Error(`${url}: too many redirections`);
};

// The user of a token (/rest/v0/users/me): refused (HTTP 401: expired or revoked), or why it
// is not known; never the body of an answer (an unexpected one could hold anything)
export type XoUserAnswer =
  | { readonly user: { readonly id: string } }
  | { readonly refused: true }
  | { readonly error: string };

export async function xoUser(creds: XoCredentials, get: XoGet = xoGet): Promise<XoUserAnswer> {
  const url = `${creds.url}/rest/v0/users/me`;
  let me;
  try {
    me = await get(`${url}?fields=id`, creds.token, creds.insecure);
  } catch (err) {
    return { error: `${creds.url}: ${(err as Error).message}` };
  }
  if (me.status === 401) {
    return { refused: true };
  }
  if (me.status !== 200) {
    return { error: `${url} answered HTTP ${me.status}` };
  }
  let body: { id?: unknown } = {};
  try {
    body = JSON.parse(me.body) as typeof body;
  } catch {
    // not JSON: the id is missing below
  }
  if (typeof body.id !== "string" || !/^[\w-]+$/.test(body.id)) {
    return { error: `${url}: no id of the user in its answer` };
  }
  return { user: { id: body.id } };
}

// A token of a user, as Xen Orchestra lists them: its id is the token itself, compared here
// and never kept
export interface ListedToken {
  readonly expiration?: number;
}

// The token `wanted` among the tokens of `userId`, listed with the token of `creds`: what is
// known of it, without its id
export async function findToken(
  creds: XoCredentials,
  userId: string,
  wanted: string,
  get: XoGet = xoGet
): Promise<{ readonly token: ListedToken } | { readonly error: string }> {
  const url = `${creds.url}/rest/v0/users/${userId}/authentication_tokens`;
  let res;
  try {
    res = await get(url, creds.token, creds.insecure);
  } catch (err) {
    return { error: `${url}: ${(err as Error).message}` };
  }
  if (res.status !== 200) {
    return { error: `${url} answered HTTP ${res.status}` };
  }
  let list: unknown;
  try {
    list = JSON.parse(res.body);
  } catch {
    return { error: `${url}: not JSON` };
  }
  const found = Array.isArray(list)
    ? (list as (ListedToken & { id?: unknown })[]).find((t) => t?.id === wanted)
    : undefined;
  if (found === undefined) {
    return { error: `${url}: the token is not among those of its user` };
  }
  const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return { token: { expiration: number(found.expiration) } };
}

export interface TokenCheck {
  // undefined when Xen Orchestra could not tell (unreachable, an unexpected answer)
  readonly valid?: boolean;
  // milliseconds since the epoch, undefined when not known
  readonly expiration?: number;
  // why the check is incomplete; never holds a token
  readonly error?: string;
}

// Whether Xen Orchestra accepts the token of `creds`, and its expiration: its user, then the
// tokens of that user, among which the one whose id is the token
export async function checkToken(creds: XoCredentials, get: XoGet = xoGet): Promise<TokenCheck> {
  const me = await xoUser(creds, get);
  if ("refused" in me) {
    return { valid: false };
  }
  if ("error" in me) {
    return { error: me.error };
  }
  const found = await findToken(creds, me.user.id, creds.token, get);
  if ("error" in found) {
    return { valid: true, error: found.error };
  }
  if (found.token.expiration === undefined) {
    return { valid: true, error: "the token has no expiration" };
  }
  return { valid: true, expiration: found.token.expiration };
}
