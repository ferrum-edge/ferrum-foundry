/* ------------------------------------------------------------------ */
/*  Who may do what, through the real proxy (issue #380)               */
/* ------------------------------------------------------------------ */

import {
  expect,
  test,
  FOUNDRY_URL,
  IDENTITY_HEADER,
  NAMESPACE,
  NAMESPACE_B,
  proofSecret,
} from "../support/stack";
import { mayCarrySecret } from "../support/may-carry-secret.mjs";

const SIGN_IN_TO_FERRUM_FOUNDRY_PATTERN = /sign in to ferrum foundry/i;
const CREATE_PROXY_PATTERN = /create proxy/i;
const VIEWER_ROLE_WHICH_CANNOT_CREATE_PATTERN =
  /viewer role, which cannot create, edit, or delete proxies/i;
const PROXY_CONFIGURATION_IS_READ_ONLY_PATTERN = /proxy configuration is read-only/i;
const CANCEL_PATTERN = /^cancel$/i;
const CANNOT_CREATE_EDIT_OR_DELETE_PATTERN = /cannot create, edit, or delete proxies/i;
const PROXIES_PATTERN = /\/proxies(\?.*)?$/;
const DEMO_SIGN_IN_PATTERN = /\/oauth2\/start(\?.*)?$/;

const ADMIN_ROUTE = "/api/proxy/proxies?offset=0&limit=1";

test.describe("authorization through the identity proxy", () => {
  test("an unauthenticated browser never reaches an admin surface", async ({ request }) => {
    const response = await request.get(`${FOUNDRY_URL}/proxies`, {
      maxRedirects: 0,
      headers: { [IDENTITY_HEADER]: "not-a-known-identity" },
    });
    expect(response.status()).toBe(302);
    expect(response.headers().location).toContain("/oauth2/start");

    // The SPA polls its session on load. That must stay a raw 401 rather than
    // a sign-in page, or the app shows a generic session error where it
    // expects JSON.
    const session = await request.get(`${FOUNDRY_URL}/api/auth/session`, {
      maxRedirects: 0,
      headers: { [IDENTITY_HEADER]: "not-a-known-identity" },
    });
    expect(session.status()).toBe(401);
  });

  test("a browser without the demo header signs in on the stub's sign-in page", async ({
    browser,
  }) => {
    // A browser cannot add X-Demo-Identity, and getting started tells a new
    // user to open the demo URL (#777). The stub's sign-in page keeps the
    // chosen identity in a cookie; sign-out forgets it.
    const context = await browser.newContext({ baseURL: FOUNDRY_URL });
    try {
      const page = await context.newPage();
      await page.goto("/proxies");
      await expect(page).toHaveURL(DEMO_SIGN_IN_PATTERN);
      await page.getByRole("button", { name: "viewer", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Proxies", exact: true })).toBeVisible();
      const role = async () => {
        const session = await page.request.get("/api/auth/session");
        expect(session.status()).toBe(200);
        return ((await session.json()) as { principal: { role: string } }).principal.role;
      };
      expect(await role()).toBe("viewer");

      // Only a POST from the demo's own pages changes the identity: a GET, a
      // POST from another origin (with or without Fetch Metadata) and one whose
      // Fetch Metadata is not same-origin are refused, and so is a cross-site
      // sign-out; each leaves the cookie and the viewer session as they were.
      // (These API requests send only the headers given here.)
      const origin = new URL(page.url()).origin;
      const refused = [
        { status: 405, send: () => page.request.get("/oauth2/demo-sign-in/admin", { maxRedirects: 0 }) },
        ...(
          [
            { Origin: "https://elsewhere.example" },
            { Origin: "https://elsewhere.example", "Sec-Fetch-Site": "cross-site" },
            { Origin: origin, "Sec-Fetch-Site": "same-site" },
            { Origin: origin, "Sec-Fetch-Site": "cross-site" },
          ] as Record<string, string>[]
        ).map((headers) => ({
          status: 403,
          send: () => page.request.post("/oauth2/demo-sign-in/admin", { headers, maxRedirects: 0 }),
        })),
        ...["cross-site", "same-site"].map((site) => ({
          status: 403,
          send: () =>
            page.request.get("/oauth2/sign_out", { headers: { "Sec-Fetch-Site": site }, maxRedirects: 0 }),
        })),
      ];
      // The identity cookie is HttpOnly and SameSite=Strict, and a request
      // header still takes precedence over it.
      const identityCookie = (await context.cookies()).find((c) => c.name === "ferrum_demo_identity");
      expect(identityCookie?.value).toBe("viewer");
      expect(identityCookie?.httpOnly).toBe(true);
      expect(identityCookie?.sameSite).toBe("Strict");
      // (Sent outside the browser's session, with the cookie alone and then with
      // the header too, so the browser's own session is not touched.)
      const sessionRole = async (headers: Record<string, string>) => {
        const response = await fetch(new URL("/api/auth/session", page.url()), { headers });
        expect(response.status).toBe(200);
        return ((await response.json()) as { principal: { role: string } }).principal.role;
      };
      const cookieOnly = { Cookie: `ferrum_demo_identity=${identityCookie?.value}` };
      expect(await sessionRole(cookieOnly)).toBe("viewer");
      expect(await sessionRole({ ...cookieOnly, [IDENTITY_HEADER]: "admin" })).toBe("admin");
      for (const { status, send } of refused) {
        const response = await send();
        expect(response.status()).toBe(status);
        expect(response.headers()["set-cookie"]).toBeUndefined();
        expect((await context.cookies()).find((c) => c.name === "ferrum_demo_identity")?.value).toBe("viewer");
        expect(await role()).toBe("viewer");
      }

      // Foundry's own Sign out button ends the BFF session and lands on the
      // stub's sign-in page, which forgets the identity.
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page).toHaveURL(DEMO_SIGN_IN_PATTERN);
      const signedOut = await page.request.get("/api/auth/session", { maxRedirects: 0 });
      expect(signedOut.status()).toBe(401);
    } finally {
      await context.close();
    }
  });

  test("a user authenticated at the IdP but in no Ferrum group is refused", async ({
    signIn,
    request,
  }) => {
    // The identity provider admitted them. The group-to-role policy maps them
    // to no role, so Foundry refuses — the second of the two denials.
    const api = await request.get(`${FOUNDRY_URL}${ADMIN_ROUTE}`, {
      headers: { [IDENTITY_HEADER]: "unmapped", "X-Ferrum-Namespace": NAMESPACE },
    });
    expect(api.status()).toBe(401);
    expect(api.headers()["x-ferrum-auth-layer"]).toBe("bff");

    const { page } = await signIn("unmapped");
    await page.goto("/proxies");
    await expect(page.getByText(SIGN_IN_TO_FERRUM_FOUNDRY_PATTERN)).toBeVisible();
    // No administrative content leaked behind the gate.
    await expect(page.getByRole("link", { name: "Consumers" })).toHaveCount(0);
  });

  test("a client cannot elevate itself with identity headers", async ({ request }) => {
    // Every one of these is overwritten by the proxy. If any were forwarded,
    // a browser could make itself an administrator.
    const proofUrl = new URL(ADMIN_ROUTE, FOUNDRY_URL);
    if (!mayCarrySecret(proofUrl)) {
      throw new Error(
        `Refusing to send the proof secret to ${proofUrl}: use https or a loopback address.`,
      );
    }
    const forged = await request.get(proofUrl.href, {
      maxRedirects: 0,
      headers: {
        // The real secret: a client holding it must still be unable to assert
        // its own identity. A guessed one would be refused regardless.
        "X-Ferrum-Auth-Secret": proofSecret(),
        "X-Forwarded-User": "mallory",
        "X-Ferrum-Role": "admin",
        "X-Ferrum-Namespaces": `${NAMESPACE},${NAMESPACE_B}`,
        "X-Ferrum-Namespace": NAMESPACE,
      },
    });
    expect(forged.status()).toBe(401);

    // Nor can a viewer promote itself by claiming a role alongside a valid
    // identity: the proxy replaces the header the stub's group mapping set.
    const promoted = await request.get(`${FOUNDRY_URL}${ADMIN_ROUTE}`, {
      headers: {
        [IDENTITY_HEADER]: "viewer",
        "X-Ferrum-Role": "admin",
        "X-Ferrum-Namespace": NAMESPACE,
      },
    });
    expect(promoted.status()).toBe(200);

    const session = await request.get(`${FOUNDRY_URL}/api/auth/session`, {
      headers: { [IDENTITY_HEADER]: "viewer", "X-Ferrum-Role": "admin" },
    });
    expect(session.status()).toBe(200);
    expect(((await session.json()) as { principal: { role: string } }).principal.role).toBe(
      "viewer",
    );
  });

  test("a viewer gets every surface read-only, with the reason before any edit", async ({
    signIn,
  }) => {
    const { page } = await signIn("viewer");

    await page.goto("/proxies");
    await expect(page.getByRole("heading", { name: "Proxies", exact: true })).toBeVisible();

    // The reason is on screen before anything is edited, and every write
    // control carries it as its accessible name rather than just looking grey.
    const create = page.getByRole("button", { name: CREATE_PROXY_PATTERN });
    await expect(create.first()).toBeDisabled();
    for (const control of await create.all()) {
      await expect(control).toBeDisabled();
      // The reason is the control's accessible description, so a screen
      // reader gets it too — not only a grey button.
      const describedBy = await control.getAttribute("aria-describedby");
      expect(describedBy, "a denied control must describe why").toBeTruthy();
      await expect(page.locator(`[id="${describedBy}"]`)).toContainText(
        VIEWER_ROLE_WHICH_CANNOT_CREATE_PATTERN,
      );
    }

    // The create page is presented read-only rather than accepting a full
    // form and failing with a 403 at the end of it.
    await page.goto("/proxies/new");
    await expect(page.getByText(PROXY_CONFIGURATION_IS_READ_ONLY_PATTERN)).toBeVisible();
    // A read-only surface still shows everything the editable one does.
    await expect(page.getByLabel("Backend Host", { exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: CANCEL_PATTERN })).toBeEnabled();
  });

  test("a read the gateway withholds from a viewer is a denial, not an empty store", async ({
    signIn,
  }) => {
    // Ferrum Edge requires admin for the audit log. The pinned gateway
    // answers the viewer 403; the page must say so rather than claim that no
    // audit events exist (#385).
    const { page } = await signIn("viewer");
    await page.goto("/audit");
    // Reads retry with backoff before settling as an error, so allow for it.
    await expect(page.getByText("Audit log: read not permitted for this session")).toBeVisible({
      timeout: 30_000,
    });
  });

  test("an operator may write, and the gateway agrees", async ({ signIn, request }) => {
    const { page } = await signIn("operator");
    await page.goto("/proxies");
    await expect(page.getByRole("heading", { name: "Proxies", exact: true })).toBeVisible();
    await expect(page.getByText(CANNOT_CREATE_EDIT_OR_DELETE_PATTERN)).toHaveCount(0);

    const read = await request.get(`${FOUNDRY_URL}${ADMIN_ROUTE}`, {
      headers: { [IDENTITY_HEADER]: "operator", "X-Ferrum-Namespace": NAMESPACE },
    });
    expect(read.status()).toBe(200);
  });

  test("a namespace outside the grant is refused, whatever the role", async ({ request }) => {
    for (const identity of ["viewer", "operator", "admin"]) {
      const response = await request.get(`${FOUNDRY_URL}${ADMIN_ROUTE}`, {
        headers: {
          [IDENTITY_HEADER]: identity,
          "X-Ferrum-Namespace": "a-namespace-nobody-granted",
        },
      });
      expect(response.status(), `${identity} reading an ungranted namespace`).toBe(403);
    }

    // The E2E-only policy grants two namespaces to admins and one to operators.
    const adminSecond = await request.get(`${FOUNDRY_URL}${ADMIN_ROUTE}`, {
      headers: { [IDENTITY_HEADER]: "admin", "X-Ferrum-Namespace": NAMESPACE_B },
    });
    expect(adminSecond.status()).toBe(200);

    const operatorSecond = await request.get(`${FOUNDRY_URL}${ADMIN_ROUTE}`, {
      headers: { [IDENTITY_HEADER]: "operator", "X-Ferrum-Namespace": NAMESPACE_B },
    });
    expect(operatorSecond.status()).toBe(403);
  });

  test("a namespace-scoped admin lands on Proxies and is not offered fleet TLS", async ({
    signIn,
    request,
  }) => {
    // Every starter identity holds namespace grants, the admin included, so
    // the fleet-wide Dashboard is not its landing page (#565).
    const { page } = await signIn("admin");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Proxies", exact: true })).toBeVisible();
    await expect(page).toHaveURL(PROXIES_PATTERN);
    await expect(page.getByRole("link", { name: "TLS", exact: true })).toHaveCount(0);

    // Every TLS route, reads and validation included, is refused to a scoped
    // session by the BFF and by Ferrum Edge v0.9.16+ (ferrum-edge#6093). The
    // page says so instead of offering any TLS read or control.
    await page.goto("/tls");
    await expect(page.getByText("TLS management is unavailable")).toBeVisible();
    await expect(page.getByRole("button", { name: "Rotate Now" })).toHaveCount(0);

    const read = await request.get(`${FOUNDRY_URL}/api/proxy/admin/tls/inventory`, {
      headers: { [IDENTITY_HEADER]: "admin" },
    });
    expect(read.status()).toBe(403);
    expect(await read.json()).toEqual({ error: "Namespace access denied" });
  });

  test("a write without a session and CSRF grant is refused", async ({ request }) => {
    const response = await request.post(`${FOUNDRY_URL}/api/proxy/upstreams`, {
      headers: { [IDENTITY_HEADER]: "admin", "X-Ferrum-Namespace": NAMESPACE },
      data: { id: "must-not-exist", algorithm: "round_robin", targets: [] },
    });
    expect(response.status()).toBe(403);

    // And it really did not happen.
    const check = await request.get(`${FOUNDRY_URL}/api/proxy/upstreams/must-not-exist`, {
      headers: { [IDENTITY_HEADER]: "admin", "X-Ferrum-Namespace": NAMESPACE },
    });
    expect(check.status()).toBe(404);
  });
});
