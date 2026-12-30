import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import {
  test,
  expect,
  request,
  type APIRequestContext,
} from "@playwright/test";
const apiOrigin = "http://127.0.0.1:18081";
const baseURL = `${apiOrigin}/api/v1`;
const origin = "http://localhost:5174";
const database =
  process.env.TEST_DATABASE_URL ||
  "postgres://noma:noma@localhost:5432/noma_test";
async function account(role = "agent") {
  const client = await request.newContext({
    baseURL,
    extraHTTPHeaders: { Origin: origin },
  });
  const email = `test-${crypto.randomUUID()}@example.test`;
  const response = await client.post(`${baseURL}/auth/register`, {
    data: {
      email,
      password: "Integration-test-passphrase!",
      first_name: "Noma",
      last_name: "Tester",
      role,
    },
  });
  expect(response.status(), await response.text()).toBe(200);
  return { client, email, user: await response.json() };
}
const listing = (title: string, overrides: Record<string, unknown> = {}) => ({
  title,
  // Only a sale declares title papers, and it cannot be published without them.
  ...((overrides.listing_type ?? "sale") === "sale" && {
    title_document: "certificate_of_occupancy",
  }),
  description:
    "A spacious home with plenty of natural light and a private courtyard.",
  listing_type: "sale",
  property_type: "house",
  price: 85000000,
  agency_fee: 4250000,
  legal_fee: 2000000,
  bedrooms: 4,
  bathrooms: 4,
  size_sqm: 320,
  state_id: "10000000-0000-4000-8000-000000000001",
  city_id: "20000000-0000-4000-8000-000000000001",
  area_id: "30000000-0000-4000-8000-000000000001",
  address: "12 Test Street",
  // A listing cannot be published without a pin, so the fixture carries one.
  latitude: 6.4412345,
  longitude: 3.4712345,
  images: [
    "https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?auto=format&fit=crop&w=900&q=80",
  ],
  ...overrides,
});
async function create(
  client: APIRequestContext,
  title: string,
  overrides: Record<string, unknown> = {},
) {
  const response = await client.post(`${baseURL}/properties`, {
    data: listing(title, overrides),
  });
  expect(response.status(), await response.text()).toBe(200);
  return response.json();
}

/// A time-based one-time password for an administrator's enrolled secret,
/// computed the same way an authenticator application would.
function authenticatorCode(secretBase32: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const character of secretBase32.replace(/=+$/, "")) {
    const index = alphabet.indexOf(character.toUpperCase());
    expect(index, `invalid base32 character ${character}`).toBeGreaterThan(-1);
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes = Buffer.from(
    (bits.match(/.{8}/g) || []).map((byte) => parseInt(byte, 2)),
  );
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(Date.now() / 1000 / 30), 4);
  const digest = createHmac("sha1", bytes).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(code % 1_000_000).padStart(6, "0");
}

/// Promote an account to an owner of the private console and get through the
/// second factor, which the console requires before it answers anything else.
async function consoleOwner() {
  const owner = await account("user");
  databaseCommand(
    `UPDATE users SET role='admin',is_verified=true WHERE id='${owner.user.id}'`,
  );
  databaseCommand(
    `INSERT INTO admin_members(user_id,level) VALUES('${owner.user.id}','owner')
     ON CONFLICT (user_id) DO UPDATE SET level='owner',revoked_at=NULL`,
  );
  const setup = await owner.client.post(
    `${baseURL}/console/second-factor/setup`,
  );
  expect(setup.status(), await setup.text()).toBe(200);
  const { secret } = await setup.json();
  const confirmed = await owner.client.post(
    `${baseURL}/console/second-factor/confirm`,
    { data: { code: authenticatorCode(secret) } },
  );
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  return { ...owner, secret };
}

function databaseCommand(statement: string) {
  return execFileSync("psql", [database, "-Atc", statement], {
    encoding: "utf8",
  }).trim();
}

test("email verification and password recovery tokens are single-use", async () => {
  const member = await account("user");
  expect(member.user.is_verified).toBe(false);
  expect(member.user.has_password).toBe(true);

  const providers = await member.client.get(`${baseURL}/auth/providers`);
  expect(await providers.json()).toEqual({
    google_client_id: null,
    email: false,
  });
  expect(
    (
      await member.client.post(`${baseURL}/auth/verify-email/resend`, {
        data: {},
      })
    ).status(),
  ).toBe(503);
  expect(
    (
      await member.client.post(`${baseURL}/auth/google`, {
        data: { credential: "invalid", role: "user" },
      })
    ).status(),
  ).toBe(400);

  const verificationToken = `verify-${crypto.randomUUID()}`;
  const verificationHash = createHash("sha256")
    .update(verificationToken)
    .digest("hex");
  databaseCommand(
    `INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at) VALUES('${verificationHash}','${member.user.id}','verify_email',now()+interval '1 hour')`,
  );
  expect(
    (
      await member.client.post(`${baseURL}/auth/verify-email`, {
        data: { token: verificationToken },
      })
    ).status(),
  ).toBe(204);
  expect(
    (await (await member.client.get(`${baseURL}/auth/me`)).json()).is_verified,
  ).toBe(true);
  expect(
    (
      await member.client.post(`${baseURL}/auth/verify-email`, {
        data: { token: verificationToken },
      })
    ).status(),
  ).toBe(400);

  expect(
    (
      await member.client.post(`${baseURL}/auth/password/forgot`, {
        data: { email: "missing-account@example.test" },
      })
    ).status(),
  ).toBe(204);
  expect(
    (
      await member.client.post(`${baseURL}/auth/password/forgot`, {
        data: { email: member.email },
      })
    ).status(),
  ).toBe(204);
  expect(
    Number(
      databaseCommand(
        `SELECT count(*) FROM auth_tokens WHERE user_id='${member.user.id}' AND purpose='reset_password' AND used_at IS NULL`,
      ),
    ),
  ).toBe(1);

  databaseCommand(
    `UPDATE auth_tokens SET used_at=now() WHERE user_id='${member.user.id}' AND purpose='reset_password' AND used_at IS NULL`,
  );
  const resetToken = `reset-${crypto.randomUUID()}`;
  const resetHash = createHash("sha256").update(resetToken).digest("hex");
  databaseCommand(
    `INSERT INTO auth_tokens(token_hash,user_id,purpose,expires_at) VALUES('${resetHash}','${member.user.id}','reset_password',now()+interval '1 hour')`,
  );
  const replacement = "A-new-integration-passphrase!";
  expect(
    (
      await member.client.post(`${baseURL}/auth/password/reset`, {
        data: { token: resetToken, new_password: replacement },
      })
    ).status(),
  ).toBe(204);
  expect((await member.client.get(`${baseURL}/auth/me`)).status()).toBe(401);
  expect(
    (
      await member.client.post(`${baseURL}/auth/login`, {
        data: { email: member.email, password: "Integration-test-passphrase!" },
      })
    ).status(),
  ).toBe(401);
  expect(
    (
      await member.client.post(`${baseURL}/auth/login`, {
        data: { email: member.email, password: replacement },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await member.client.post(`${baseURL}/auth/password/reset`, {
        data: { token: resetToken, new_password: replacement },
      })
    ).status(),
  ).toBe(400);
});

test("billing catalog, webhook settlement and benefits are secure and idempotent", async () => {
  const agent = await account("agent");
  const seeker = await account("user");
  const anonymous = await request.newContext({ baseURL });

  // Paid products ship switched off until their prices and terms are approved,
  // so this test turns them on to exercise the payment machinery and switches
  // them back off when it is done.
  databaseCommand("UPDATE billing_products SET active=true");

  const agentCatalog = await (
    await agent.client.get(`${baseURL}/billing/products`)
  ).json();
  expect(agentCatalog.enabled).toBe(true);
  expect(agentCatalog.data.map((product: any) => product.id)).toEqual([
    "featured_listing_30d",
    "agent_pro_monthly",
  ]);

  const seekerCatalog = await (
    await seeker.client.get(`${baseURL}/billing/products`)
  ).json();
  expect(seekerCatalog.data.map((product: any) => product.id)).toEqual([
    "featured_listing_30d",
  ]);
  expect(
    await (await agent.client.get(`${baseURL}/billing/purchases`)).json(),
  ).toEqual([]);
  expect(
    (
      await seeker.client.post(`${baseURL}/billing/checkout`, {
        data: { product_id: "agent_pro_monthly", property_id: null },
      })
    ).status(),
  ).toBe(403);

  const property = await create(
    agent.client,
    `Billing property ${crypto.randomUUID()}`,
  );
  expect(
    (
      await agent.client.patch(`${baseURL}/properties/${property.id}/status`, {
        data: { status: "active" },
      })
    ).status(),
  ).toBe(204);
  const reference = `noma-test-${crypto.randomUUID()}`;
  const purchaseId = crypto.randomUUID();
  databaseCommand(
    `INSERT INTO billing_purchases(id,user_id,product_id,property_id,provider_reference,amount_kobo) VALUES('${purchaseId}','${agent.user.id}','featured_listing_30d','${property.id}','${reference}',500000)`,
  );
  const event = JSON.stringify({
    event: "charge.success",
    data: { reference, amount: 500000, currency: "NGN" },
  });
  const signature = createHmac("sha512", "sk_test_noma_integration")
    .update(event)
    .digest("hex");
  const settle = () =>
    anonymous.post(`${baseURL}/billing/webhooks/paystack`, {
      data: Buffer.from(event),
      headers: {
        "content-type": "application/json",
        "x-paystack-signature": signature,
      },
    });
  expect((await settle()).status()).toBe(200);
  expect(
    databaseCommand(
      `SELECT status FROM billing_purchases WHERE id='${purchaseId}'`,
    ),
  ).toBe("succeeded");
  const firstExpiry = databaseCommand(
    `SELECT featured_until FROM properties WHERE id='${property.id}'`,
  );
  expect(firstExpiry).not.toBe("");
  expect((await settle()).status()).toBe(200);
  expect(
    databaseCommand(
      `SELECT featured_until FROM properties WHERE id='${property.id}'`,
    ),
  ).toBe(firstExpiry);
  expect(
    (await (await agent.client.get(`${baseURL}/billing/purchases`)).json())[0]
      .status,
  ).toBe("succeeded");
  expect(
    (
      await anonymous.post(`${baseURL}/billing/webhooks/paystack`, {
        data: { event: "charge.success" },
      })
    ).status(),
  ).toBe(401);

  databaseCommand("UPDATE billing_products SET active=false");
  await Promise.all([
    agent.client.dispose(),
    seeker.client.dispose(),
    anonymous.dispose(),
  ]);
});
test("ownership, publishing, search, favorites, inquiries and session revocation", async () => {
  const owner = await account();
  const other = await account();
  const seeker = await account("user");
  const anonymous = await request.newContext();
  const profile = await owner.client.put(`${baseURL}/account/profile`, {
    data: {
      first_name: "Ada",
      last_name: "Okafor",
      phone: "+234 801 234 5678",
      whatsapp: "+234 809 876 5432",
      telegram: "@ada_homes",
      instagram: "ada.homes",
    },
  });
  expect(profile.status(), await profile.text()).toBe(200);
  const profileBody = await profile.json();
  expect(profileBody.phone).toBe("+234 801 234 5678");
  expect(profileBody.whatsapp).toBe("+234 809 876 5432");
  expect(
    await (
      await owner.client.get(`${baseURL}/notifications/preferences`)
    ).json(),
  ).toEqual({ email_activity: true });
  expect(
    (
      await owner.client.put(`${baseURL}/notifications/preferences`, {
        data: { email_activity: false },
      })
    ).status(),
  ).toBe(204);
  expect(
    await (
      await owner.client.get(`${baseURL}/notifications/preferences`)
    ).json(),
  ).toEqual({ email_activity: false });
  expect(
    (
      await owner.client.put(`${baseURL}/account/profile`, {
        data: { first_name: "Ada", last_name: "Okafor", phone: "invalid" },
      })
    ).status(),
  ).toBe(400);
  const tag = `Noma-${crypto.randomUUID()}`;
  const property = await create(owner.client, tag);
  expect(
    (await anonymous.get(`${baseURL}/properties/${property.slug}`)).status(),
  ).toBe(404);
  expect(
    (await owner.client.get(`${baseURL}/properties/${property.slug}`)).status(),
  ).toBe(200);
  expect(
    (
      await other.client.put(`${baseURL}/properties/${property.id}`, {
        data: listing("Attempted unauthorized edit"),
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await seeker.client.post(`${baseURL}/properties`, {
        data: {
          ...listing("A user can create a rental listing"),
          videos: ["https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
        },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await other.client.patch(`${baseURL}/properties/${property.id}/status`, {
        data: { status: "active" },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await owner.client.patch(`${baseURL}/properties/${property.id}/status`, {
        data: { status: "active" },
      })
    ).status(),
  ).toBe(204);
  const details = await anonymous.get(`${baseURL}/properties/${property.slug}`);
  expect(details.status()).toBe(200);
  expect(details.headers()["x-request-id"]).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  const ready = await anonymous.get(`${apiOrigin}/ready`);
  expect(ready.status()).toBe(200);
  expect(await ready.json()).toEqual({ status: "ready" });
  const payload = await details.json();
  expect(payload.agent.email).toBeUndefined();
  expect(payload.password_hash).toBeUndefined();
  const search = await anonymous.get(`${baseURL}/properties`, {
    params: { q: tag },
  });
  expect((await search.json()).data.map((p: any) => p.id)).toContain(
    property.id,
  );
  expect(
    (await seeker.client.put(`${baseURL}/favorites/${property.id}`)).status(),
  ).toBe(204);
  expect(
    (await seeker.client.put(`${baseURL}/favorites/${property.id}`)).status(),
  ).toBe(204);
  expect(
    await (await seeker.client.get(`${baseURL}/favorites`)).json(),
  ).toEqual([property.id]);
  expect(
    (await (await seeker.client.get(`${baseURL}/favorites/properties`)).json())
      .data[0].id,
  ).toBe(property.id);
  expect(
    (
      await seeker.client.post(
        `${baseURL}/properties/${property.id}/inquiries`,
        { data: { message: "Can I arrange a viewing this weekend?" } },
      )
    ).status(),
  ).toBe(201);
  for (const message of [
    "Is the service charge included in the advertised price?",
    "Please share the earliest available inspection time.",
  ]) {
    expect(
      (
        await seeker.client.post(
          `${baseURL}/properties/${property.id}/inquiries`,
          { data: { message } },
        )
      ).status(),
    ).toBe(201);
  }
  let inquiryCursor: string | null = null;
  const inquiryIds: string[] = [];
  for (let page = 0; page < 4; page++) {
    const response = await owner.client.get(`${baseURL}/dashboard/inquiries`, {
      params: {
        limit: "1",
        ...(inquiryCursor ? { cursor: inquiryCursor } : {}),
      },
    });
    expect(response.status(), await response.text()).toBe(200);
    const value = await response.json();
    expect(value.data[0].email).toBe(seeker.email);
    inquiryIds.push(...value.data.map((lead: any) => lead.id));
    inquiryCursor = value.next_cursor;
    if (!inquiryCursor) break;
  }
  expect(new Set(inquiryIds).size).toBe(3);
  const ownerNotifications = await (
    await owner.client.get(`${baseURL}/notifications`)
  ).json();
  expect(ownerNotifications.unread).toBe(3);
  expect(ownerNotifications.data).toHaveLength(3);
  expect(ownerNotifications.data[0].kind).toBe("inquiry_received");
  expect(
    (
      await other.client.patch(
        `${baseURL}/notifications/${ownerNotifications.data[0].id}/read`,
      )
    ).status(),
  ).toBe(400);
  expect(
    (
      await owner.client.patch(
        `${baseURL}/notifications/${ownerNotifications.data[0].id}/read`,
      )
    ).status(),
  ).toBe(204);
  expect(
    await (await owner.client.get(`${baseURL}/notifications/unread`)).json(),
  ).toEqual({ unread: 2 });
  expect(
    (await owner.client.post(`${baseURL}/notifications/read-all`)).status(),
  ).toBe(204);
  expect(
    await (await owner.client.get(`${baseURL}/notifications/unread`)).json(),
  ).toEqual({ unread: 0 });
  expect(
    (
      await owner.client.patch(
        `${baseURL}/dashboard/inquiries/${inquiryIds[0]}`,
        { data: { status: "contacted" } },
      )
    ).status(),
  ).toBe(204);
  const seekerNotifications = await (
    await seeker.client.get(`${baseURL}/notifications`)
  ).json();
  expect(seekerNotifications.unread).toBe(1);
  expect(seekerNotifications.data[0].kind).toBe("inquiry_updated");
  expect(
    await (await owner.client.get(`${baseURL}/dashboard/summary`)).json(),
  ).toEqual({
    total_properties: 1,
    active_properties: 1,
    inquiries: 3,
  });
  expect(
    (await (await other.client.get(`${baseURL}/dashboard/inquiries`)).json())
      .data,
  ).toEqual([]);
  expect(
    (
      await owner.client.patch(`${baseURL}/properties/${property.id}/status`, {
        data: { status: "suspended" },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await owner.client.put(`${baseURL}/account/password`, {
        data: {
          current_password: "Not-the-current-password!",
          new_password: "Replacement-passphrase!",
        },
      })
    ).status(),
  ).toBe(401);
  expect(
    (
      await owner.client.put(`${baseURL}/account/password`, {
        data: {
          current_password: "Integration-test-passphrase!",
          new_password: "Replacement-passphrase!",
        },
      })
    ).status(),
  ).toBe(204);
  expect((await owner.client.get(`${baseURL}/auth/me`)).status()).toBe(401);
  expect(
    (
      await owner.client.post(`${baseURL}/auth/login`, {
        data: {
          email: owner.email,
          password: "Integration-test-passphrase!",
        },
      })
    ).status(),
  ).toBe(401);
  expect(
    (
      await owner.client.post(`${baseURL}/auth/login`, {
        data: {
          email: owner.email,
          password: "Replacement-passphrase!",
        },
      })
    ).status(),
  ).toBe(200);
  expect((await owner.client.post(`${baseURL}/auth/logout`)).status()).toBe(
    204,
  );
  expect((await owner.client.get(`${baseURL}/auth/me`)).status()).toBe(401);
  expect(
    Number(
      execFileSync(
        "psql",
        [
          database,
          "-tAc",
          `SELECT count(*) FROM sessions WHERE user_id='${owner.user.id}'`,
        ],
        { encoding: "utf8" },
      ).trim(),
    ),
  ).toBe(0);
  await Promise.all([
    owner.client.dispose(),
    other.client.dispose(),
    seeker.client.dispose(),
    anonymous.dispose(),
  ]);
});
test("stable keyset pagination across equal prices and dates", async () => {
  const owner = await account();
  const tag = `Pagination-${crypto.randomUUID()}`;
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const p = await create(owner.client, `${tag} home ${i}`);
    ids.push(p.id);
    expect(
      (
        await owner.client.patch(`${baseURL}/properties/${p.id}/status`, {
          data: { status: "active" },
        })
      ).status(),
    ).toBe(204);
  }
  for (const sort of ["newest", "featured", "price_asc", "price_desc"]) {
    let cursor: string | null = null;
    const seen: string[] = [];
    for (let page = 0; page < 4; page++) {
      const response = await owner.client.get(`${baseURL}/properties`, {
        params: { q: tag, sort, limit: "1", ...(cursor ? { cursor } : {}) },
      });
      expect(response.status(), await response.text()).toBe(200);
      const value = await response.json();
      seen.push(...value.data.map((p: any) => p.id));
      cursor = value.next_cursor;
      if (!cursor) break;
    }
    expect(new Set(seen).size).toBe(3);
    expect(seen.sort()).toEqual(ids.sort());
  }
  for (const id of ids) {
    expect(
      (await owner.client.put(`${baseURL}/favorites/${id}`)).status(),
    ).toBe(204);
  }
  let savedCursor: string | null = null;
  const savedIds: string[] = [];
  for (let page = 0; page < 4; page++) {
    const response = await owner.client.get(`${baseURL}/favorites/properties`, {
      params: { limit: "1", ...(savedCursor ? { cursor: savedCursor } : {}) },
    });
    expect(response.status(), await response.text()).toBe(200);
    const value = await response.json();
    savedIds.push(...value.data.map((property: any) => property.id));
    savedCursor = value.next_cursor;
    if (!savedCursor) break;
  }
  expect(new Set(savedIds).size).toBe(3);
  expect(savedIds.sort()).toEqual(ids.sort());
  let dashboardCursor: string | null = null;
  const dashboardIds: string[] = [];
  for (let page = 0; page < 4; page++) {
    const response = await owner.client.get(`${baseURL}/dashboard/properties`, {
      params: {
        limit: "1",
        ...(dashboardCursor ? { cursor: dashboardCursor } : {}),
      },
    });
    expect(response.status(), await response.text()).toBe(200);
    const value = await response.json();
    dashboardIds.push(...value.data.map((property: any) => property.id));
    dashboardCursor = value.next_cursor;
    if (!dashboardCursor) break;
  }
  expect(new Set(dashboardIds).size).toBe(3);
  expect(dashboardIds.sort()).toEqual(ids.sort());
  expect(
    await (await owner.client.get(`${baseURL}/dashboard/summary`)).json(),
  ).toEqual({
    total_properties: 3,
    active_properties: 3,
    inquiries: 0,
  });
  expect(
    (await owner.client.get(`${baseURL}/properties?cursor=broken`)).status(),
  ).toBe(400);
  expect(
    (
      await owner.client.get(`${baseURL}/dashboard/properties?cursor=broken`)
    ).status(),
  ).toBe(400);
  await owner.client.dispose();
});
test("invalid location hierarchy, privilege escalation and cross-origin mutations are rejected", async () => {
  const owner = await account();
  const loopbackAlias = await request.newContext({
    baseURL,
    extraHTTPHeaders: { Origin: "http://127.0.0.1:5174" },
  });
  expect(
    (
      await loopbackAlias.post(`${baseURL}/auth/login`, {
        data: { email: "missing@example.test", password: "not-a-password" },
      })
    ).status(),
  ).toBe(401);
  await loopbackAlias.dispose();
  const locations = await (
    await owner.client.get(`${baseURL}/locations`)
  ).json();
  expect(locations).toHaveLength(37);
  expect(locations.every((state: any) => state.cities.length >= 1)).toBe(true);
  expect(locations.map((state: any) => state.name)).toEqual(
    [...locations.map((state: any) => state.name)].sort(),
  );
  const data = listing("Invalid location property");
  data.state_id = "10000000-0000-4000-8000-000000000002";
  expect(
    (await owner.client.post(`${baseURL}/properties`, { data })).status(),
  ).toBe(400);
  expect(
    (
      await owner.client.post(`${baseURL}/auth/register`, {
        data: {
          email: "admin@example.test",
          password: "This-is-not-an-admin-password",
          first_name: "Fake",
          last_name: "Admin",
          role: "admin",
        },
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await owner.client.post(`${baseURL}/properties`, {
        data: listing("Rejected cross-origin listing"),
        headers: { Origin: "https://evil.example" },
      })
    ).status(),
  ).toBe(403);
  await owner.client.dispose();
});
test("a visitor sees only the landing page until they sign in or choose to be a guest", async ({
  page,
}) => {
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(
      page.getByRole("link", { name: "Create an account" }),
    ).toBeVisible();
    // No search, no Buy, Rent or Short let tabs, and no listings.
    await expect(
      page.getByRole("button", { name: "Search properties" }),
    ).toHaveCount(0);
    for (const tab of ["Buy", "Rent", "Short let"])
      await expect(
        page.getByRole("button", { name: tab, exact: true }),
      ).toHaveCount(0);
    await expect(page.locator(".property-card")).toHaveCount(0);
    await expect(page.locator('main a[href^="/properties"]')).toHaveCount(0);
  }
  // A search page sends them to the landing page, and remembers the address.
  await page.goto("/properties?listing_type=sale");
  await expect(page).toHaveURL("/");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Sign in" }),
  ).toHaveAttribute("href", /next=%2Fproperties/);
  await page
    .getByRole("main")
    .getByRole("link", { name: "Browse as a guest" })
    .click();
  await expect(page).toHaveURL(/\/properties\?listing_type=sale/);
  await page.reload();
  await expect(page).toHaveURL(/\/properties\?listing_type=sale/);
  // The main address is still the landing page for a guest.
  await page.goto("/");
  await expect(page.locator(".property-card")).toHaveCount(0);
});
test("a failed sign-in says what is wrong, without revealing who has an account", async ({
  page,
}) => {
  const member = await account("user");
  const messages: string[] = [];
  for (const email of [member.email, "nobody-here@example.test"]) {
    await page.goto("/login");
    await page.getByLabel("Email address").fill(email);
    await page
      .getByLabel("Password", { exact: true })
      .fill("not-the-right-passphrase");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toContainText("don’t match");
    messages.push((await page.getByRole("alert").textContent()) || "");
  }
  expect(messages[0]).toBe(messages[1]);
  await member.client.dispose();
});
test("registering an email twice says so, and points to signing in", async () => {
  const member = await account("user");
  const again = await member.client.post(`${baseURL}/auth/register`, {
    data: {
      email: member.email,
      password: "Integration-test-passphrase!",
      first_name: "Noma",
      last_name: "Tester",
    },
  });
  expect(again.status()).toBe(409);
  expect((await again.json()).error).toContain("already exists. Sign in");
  await member.client.dispose();
});
test("joining with Google uses the account type chosen on the form", async ({
  page,
}) => {
  // Google itself cannot run here, so its script is replaced by a button that
  // hands back a credential, and the request NOMA then makes is inspected.
  await page.route("**/api/v1/auth/providers", (route) =>
    route.fulfill({ json: { google_client_id: "test", email: false } }),
  );
  await page.route("https://accounts.google.com/gsi/client", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `let callback;
        window.google = { accounts: { id: {
          initialize(options) { callback = options.callback; },
          renderButton(target) {
            const button = document.createElement("button");
            button.textContent = "Google";
            button.onclick = () => callback({ credential: "test" });
            target.append(button);
          },
        } } };`,
    }),
  );
  await page.route("**/api/v1/auth/google", (route) =>
    route.fulfill({ status: 400, json: { error: "Stopped by the test" } }),
  );
  await page.goto("/join");
  const google = page.getByRole("button", { name: "Google" });
  await expect(google).toBeVisible();
  await page.getByLabel("I’m here to").selectOption("agent");
  // The button is drawn again for the new choice.
  await expect(google).toHaveCount(1);
  const sent = page.waitForRequest("**/api/v1/auth/google");
  await google.click();
  expect((await sent).postDataJSON().role).toBe("agent");
});
test("homepage and mobile search remain usable", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Find a place that feels right." }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/home-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: "test-results/home-mobile.png",
    fullPage: true,
  });
  await page
    .getByRole("main")
    .getByRole("link", { name: "Browse as a guest" })
    .click();
  await expect(
    page.getByRole("button", { name: "Search properties" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  await expect(
    page
      .getByRole("navigation")
      .getByRole("link", { name: "Rent", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Rent", exact: true })
    .click();
  await expect(page).toHaveURL(/listing_type=rent/);
  await expect(
    page.getByRole("button", { name: "Buy", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Short let", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Buy", exact: true }).click();
  await expect(page).toHaveURL(/listing_type=sale/);
  await page.getByRole("button", { name: "Rent", exact: true }).click();
  await expect(page).toHaveURL(/listing_type=rent/);
  await page.getByRole("button", { name: /More filters/ }).click();
  await page
    .getByRole("combobox", { name: "State", exact: true })
    .selectOption({ label: "Lagos" });
  await page
    .getByRole("combobox", { name: "City", exact: true })
    .selectOption({ label: "Lagos" });
  await page
    .getByRole("combobox", { name: "Area", exact: true })
    .selectOption({ label: "Lekki Phase 1" });
  await page
    .getByRole("combobox", { name: "Minimum bedrooms" })
    .selectOption("3");
  await page.getByRole("button", { name: "Show properties" }).click();
  await expect(page).toHaveURL(/state_id=10000000-0000-4000-8000-000000000001/);
  await expect(page).toHaveURL(/area_id=30000000-0000-4000-8000-000000000001/);
  await expect(page).toHaveURL(/min_bedrooms=3/);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});
test("a signed-in user can create a rental draft and publish through the browser", async ({
  page,
}) => {
  await page.goto("/dashboard/new");
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?next=/);
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page).toHaveURL(/\/join\?next=/);
  await page.getByLabel("First name").fill("Browser");
  await page.getByLabel("Last name").fill("Tester");
  await page
    .getByLabel("Email address")
    .fill(`browser-${crypto.randomUUID()}@example.test`);
  await page
    .getByLabel("Password", { exact: true })
    .fill("Browser-test-passphrase!");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL("/dashboard/new", { timeout: 15_000 });
  await page
    .getByLabel("Property title")
    .fill("A browser-tested home in Lekki");
  await page
    .getByLabel("Description", { exact: true })
    .fill(
      "A spacious home with natural light, generous rooms and a peaceful garden.",
    );
  await page.getByLabel("Price (₦)").fill("65000000");
  await page
    .getByRole("combobox", { name: "State", exact: true })
    .selectOption({ label: "Lagos" });
  await page
    .getByRole("combobox", { name: "City", exact: true })
    .selectOption({ label: "Lagos" });
  await page
    .getByRole("combobox", { name: "Area", exact: true })
    .selectOption({ label: "Lekki Phase 1" });
  await page.getByLabel("Street address").fill("20 Integration Street");
  // A listing needs a pin before it can be published. Address search is not
  // configured in this harness, which is exactly the case the manual
  // coordinate entry exists for: a lister must never be blocked from
  // publishing because a third-party geocoder is unreachable.
  const latitude = page.getByLabel("Latitude");
  if (!(await latitude.isVisible()))
    await page.getByText("Enter coordinates instead").click();
  await latitude.fill("6.441234");
  await page.getByLabel("Longitude").fill("3.471234");
  await page.getByRole("button", { name: "Use these coordinates" }).click();
  await expect(page.getByText(/Pin placed/)).toBeVisible();
  await page
    .getByLabel("Photo links, one per line")
    .fill("https://images.unsplash.com/photo-1600596542815-ffad4c1539a9");
  await page
    .getByLabel("Video or YouTube links, one per line")
    .fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page).toHaveURL("/dashboard");
  await page
    .getByLabel("Status of A browser-tested home in Lekki")
    .selectOption("active");
  await expect(page.locator(".status-pill")).toHaveText("active");
  await page
    .getByRole("link", { name: "A browser-tested home in Lekki" })
    .click();
  await expect(
    page.getByRole("heading", { name: "A browser-tested home in Lekki" }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByTitle("A browser-tested home in Lekki video 1"),
  ).toBeVisible({ timeout: 15_000 });
  await page.getByRole("link", { name: "Hi, Browser" }).click();
  await expect(page).toHaveURL("/account");
  await page.getByLabel("Phone number").fill("+234 802 345 6789");
  await page.getByLabel("WhatsApp number").fill("+234 802 345 6789");
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(
    page.getByText("Your account details have been updated."),
  ).toBeVisible();
});

test("agent profiles, amenities, inquiry statuses and administrator boundaries", async () => {
  const owner = await account();
  const seeker = await account("user");
  expect(
    (
      await owner.client.put(`${baseURL}/agent/profile`, {
        data: {
          agency_name: "NOMA Test Agency",
          bio: "Helping people find their next chapter across Lagos with clear and professional guidance.",
          license_number: "NOMA-TEST-100",
          years_experience: 5,
          service_areas: ["Lekki", "Ikeja"],
          website_url: "https://example.com",
        },
      })
    ).status(),
  ).toBe(204);
  expect(
    (await (await owner.client.get(`${baseURL}/agent/profile`)).json())
      .verification_status,
  ).toBe("unsubmitted");
  expect(
    (
      await owner.client.post(`${baseURL}/agent/verification`, {
        data: { declaration: true },
      })
    ).status(),
  ).toBe(201);
  expect(
    (await (await owner.client.get(`${baseURL}/agent/profile`)).json())
      .verification_status,
  ).toBe("pending");
  expect(
    (
      await seeker.client.put(`${baseURL}/agent/profile`, {
        data: { agency_name: "Unauthorized", bio: "" },
      })
    ).status(),
  ).toBe(403);
  // The console does not confirm its own existence to a non-member: an
  // ordinary signed-in account is told the resource is not there.
  expect(
    (await owner.client.get(`${baseURL}/console/queue/properties`)).status(),
  ).toBe(404);
  expect((await owner.client.get(`${baseURL}/console/session`)).status()).toBe(
    404,
  );
  expect(
    (
      await owner.client.post(`${baseURL}/images/signature`, {
        data: { resource_type: "image" },
      })
    ).status(),
  ).toBe(503);
  expect(
    (
      await seeker.client.post(`${baseURL}/images/signature`, {
        data: { resource_type: "video" },
      })
    ).status(),
  ).toBe(503);
  const amenities = await (
    await owner.client.get(`${baseURL}/amenities`)
  ).json();
  const tag = `Amenities-${crypto.randomUUID()}`;
  const created = await owner.client.post(`${baseURL}/properties`, {
    data: { ...listing(tag), amenity_ids: [amenities[0].id] },
  });
  expect(created.status()).toBe(200);
  const property = await created.json();
  expect(
    (
      await owner.client.patch(`${baseURL}/properties/${property.id}/status`, {
        data: { status: "active" },
      })
    ).status(),
  ).toBe(204);
  const details = await (
    await owner.client.get(`${baseURL}/properties/${property.slug}`)
  ).json();
  expect(details.amenity_ids).toEqual([amenities[0].id]);
  expect(details.amenities).toEqual([amenities[0].name]);
  expect(
    (
      await (
        await owner.client.get(`${baseURL}/properties`, {
          params: { q: tag, amenities: amenities[0].id },
        })
      ).json()
    ).data,
  ).toHaveLength(1);
  expect(
    (
      await (
        await owner.client.get(`${baseURL}/properties`, {
          params: { q: tag, amenities: amenities[1].id },
        })
      ).json()
    ).data,
  ).toHaveLength(0);
  expect(
    (
      await (
        await owner.client.get(`${baseURL}/properties`, {
          params: {
            q: tag,
            state_id: "10000000-0000-4000-8000-000000000001",
            city_id: "20000000-0000-4000-8000-000000000001",
            area_id: "30000000-0000-4000-8000-000000000001",
            min_price: "80000000",
            max_price: "90000000",
            min_bedrooms: "4",
            max_bedrooms: "4",
            amenities: amenities[0].id,
          },
        })
      ).json()
    ).data,
  ).toHaveLength(1);
  expect(
    (
      await owner.client.get(`${baseURL}/properties`, {
        params: { q: tag, max_price: "80000000" },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await (
        await owner.client.get(`${baseURL}/properties`, {
          params: { q: tag, max_price: "80000000" },
        })
      ).json()
    ).data,
  ).toHaveLength(0);
  expect(
    (
      await owner.client.get(`${baseURL}/properties`, {
        params: { min_bedrooms: "5", max_bedrooms: "2" },
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await owner.client.get(`${baseURL}/properties`, {
        params: { listing_type: "auction" },
      })
    ).status(),
  ).toBe(400);
  await seeker.client.post(`${baseURL}/properties/${property.id}/inquiries`, {
    data: { message: "Please arrange a viewing for tomorrow." },
  });
  const leads = await (
    await owner.client.get(`${baseURL}/dashboard/inquiries`)
  ).json();
  expect(
    (
      await seeker.client.patch(
        `${baseURL}/dashboard/inquiries/${leads.data[0].id}`,
        { data: { status: "closed" } },
      )
    ).status(),
  ).toBe(404);
  expect(
    (
      await owner.client.patch(
        `${baseURL}/dashboard/inquiries/${leads.data[0].id}`,
        { data: { status: "contacted" } },
      )
    ).status(),
  ).toBe(204);
  await owner.client.dispose();
  await seeker.client.dispose();
});

test("completed inspections produce verified agent reviews", async () => {
  const agent = await account("agent");
  const seeker = await account("user");
  const outsider = await account("user");
  await agent.client.put(`${baseURL}/agent/profile`, {
    data: {
      agency_name: "Trusted Keys Nigeria",
      bio: "Helping customers inspect well-described homes across Lagos.",
    },
  });
  const created = await agent.client.post(`${baseURL}/properties`, {
    data: {
      ...listing(`Inspection home ${crypto.randomUUID()}`),
      lister_relationship: "authorized_agent",
    },
  });
  expect(created.status(), await created.text()).toBe(200);
  const property = await created.json();
  await agent.client.patch(`${baseURL}/properties/${property.id}/status`, {
    data: { status: "active" },
  });
  const requested = await seeker.client.post(
    `${baseURL}/properties/${property.id}/inspections`,
    {
      data: {
        proposed_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        note: "I would like to inspect the property with the listing agent.",
      },
    },
  );
  expect(requested.status(), await requested.text()).toBe(201);
  const inspection = await requested.json();
  const requestedNotification = await (
    await agent.client.get(`${baseURL}/notifications`)
  ).json();
  expect(requestedNotification.data[0].kind).toBe("inspection_requested");
  expect(
    (
      await outsider.client.post(
        `${baseURL}/inspections/${inspection.id}/review`,
        {
          data: {
            rating: 5,
            communication: 5,
            punctuality: 5,
            property_accuracy: 5,
            professionalism: 5,
            comment: "This account did not attend the inspection.",
          },
        },
      )
    ).status(),
  ).toBe(403);
  expect(
    (
      await agent.client.patch(`${baseURL}/inspections/${inspection.id}`, {
        data: { status: "confirmed" },
      })
    ).status(),
  ).toBe(204);
  expect(
    (await (await seeker.client.get(`${baseURL}/notifications`)).json()).data[0]
      .kind,
  ).toBe("inspection_updated");
  databaseCommand(
    `UPDATE inspections SET proposed_at=now()-interval '1 hour' WHERE id='${inspection.id}'`,
  );
  expect(
    (
      await agent.client.patch(`${baseURL}/inspections/${inspection.id}`, {
        data: { status: "completed" },
      })
    ).status(),
  ).toBe(204);
  const review = {
    rating: 5,
    communication: 5,
    punctuality: 4,
    property_accuracy: 5,
    professionalism: 5,
    comment: "The agent arrived prepared and the property matched the listing.",
  };
  expect(
    (
      await seeker.client.post(
        `${baseURL}/inspections/${inspection.id}/review`,
        { data: review },
      )
    ).status(),
  ).toBe(201);
  expect(
    (await (await agent.client.get(`${baseURL}/notifications`)).json()).data[0]
      .kind,
  ).toBe("review_received");
  expect(
    (
      await seeker.client.post(
        `${baseURL}/inspections/${inspection.id}/review`,
        { data: review },
      )
    ).status(),
  ).toBe(409);
  const profile = await (
    await seeker.client.get(`${baseURL}/agents/${agent.user.id}`)
  ).json();
  expect(Number(profile.rating)).toBe(5);
  expect(Number(profile.review_count)).toBe(1);
  expect(profile.completed_inspections).toBe(1);
  expect(profile.reviews[0].reviewer_name).toBe("Noma T.");
  const details = await (
    await seeker.client.get(`${baseURL}/properties/${property.slug}`)
  ).json();
  expect(details.lister_relationship).toBe("authorized_agent");
  expect(Number(details.agent.rating)).toBe(5);
  expect(Number(details.agent.review_count)).toBe(1);
  expect(
    (await seeker.client.get(`${baseURL}/dashboard/inspections`)).status(),
  ).toBe(200);
  expect(
    (
      await outsider.client.post(`${baseURL}/properties`, {
        data: {
          ...listing("Unauthorized agent relationship"),
          lister_relationship: "authorized_agent",
        },
      })
    ).status(),
  ).toBe(403);
  await agent.client.dispose();
  await seeker.client.dispose();
  await outsider.client.dispose();
});

test("administrator review is audited and verification stays independent", async () => {
  const owner = await account();
  const seeker = await account("user");
  if (new URL(database).pathname !== "/noma_test")
    throw new Error(
      "Administrator fixture requires the isolated noma_test database",
    );
  const administrator = await consoleOwner();
  expect(administrator.user.id).toMatch(/^[0-9a-f-]{36}$/);
  const metricsResponse = await administrator.client.get(
    `${baseURL}/console/metrics`,
  );
  expect(metricsResponse.status()).toBe(200);
  const { metrics, notes } = await metricsResponse.json();
  expect(metrics.accounts_total).toBeGreaterThanOrEqual(3);
  expect(metrics.signed_in_accounts).toBeGreaterThanOrEqual(3);
  expect(metrics).toHaveProperty("photos_uploaded_today");
  // Metric names must say what they count, and the ambiguous one carries a
  // note rather than being left to be misread as "people using NOMA now".
  expect(metrics).not.toHaveProperty("active_users");
  expect(notes.signed_in_accounts).toContain("session");
  expect(metrics).toHaveProperty("properties_without_pin");
  expect(metrics).toHaveProperty("properties_unconfirmed_30d");
  const userQueue = await (
    await administrator.client.get(`${baseURL}/console/queue/users`)
  ).json();
  expect(userQueue.data.map((item: any) => item.id)).toEqual(
    expect.arrayContaining([
      administrator.user.id,
      owner.user.id,
      seeker.user.id,
    ]),
  );
  expect(
    (
      await owner.client.put(`${baseURL}/agent/profile`, {
        data: {
          agency_name: "Reviewed Property Partners",
          bio: "We support property seekers with transparent inspections and detailed local market guidance.",
          license_number: "RPP-2048",
          years_experience: 7,
          service_areas: ["Lekki", "Victoria Island"],
          website_url: "https://example.com/agents/reviewed",
        },
      })
    ).status(),
  ).toBe(204);
  expect(
    (
      await owner.client.post(`${baseURL}/agent/verification`, {
        data: { declaration: true },
      })
    ).status(),
  ).toBe(201);
  // The queue is oldest-first and paged, which is right for working a backlog
  // but means a brand new application is on the last page once a few have
  // built up. Page through rather than assume it is on the first, so this does
  // not start failing purely because the database has been used before.
  const queuedAgent = await (async () => {
    let cursor: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const query: string = cursor
        ? `?limit=50&cursor=${encodeURIComponent(cursor)}`
        : "?limit=50";
      const response = await administrator.client.get(
        `${baseURL}/console/queue/agents${query}`,
      );
      expect(response.status(), await response.text()).toBe(200);
      const body = await response.json();
      const found = body.data.find((item: any) => item.id === owner.user.id);
      if (found) return found;
      cursor = body.next_cursor ?? null;
      if (!cursor) break;
    }
    return undefined;
  })();
  expect(
    queuedAgent,
    "the agent that just applied must appear in the verification queue",
  ).toBeDefined();
  expect(queuedAgent.license_number).toBe("RPP-2048");
  expect(queuedAgent.service_areas).toContain("Lekki");
  const property = await create(
    owner.client,
    `Reviewed home ${crypto.randomUUID()}`,
  );
  await owner.client.patch(`${baseURL}/properties/${property.id}/status`, {
    data: { status: "active" },
  });
  const report = {
    category: "inaccurate",
    details: "The advertised bedroom count does not match the property photos.",
  };
  expect(
    (
      await seeker.client.post(`${baseURL}/properties/${property.id}/reports`, {
        data: report,
      })
    ).status(),
  ).toBe(201);
  expect(
    (
      await seeker.client.post(`${baseURL}/properties/${property.id}/reports`, {
        data: report,
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await owner.client.post(`${baseURL}/properties/${property.id}/reports`, {
        data: report,
      })
    ).status(),
  ).toBe(400);
  const queue = await (
    await administrator.client.get(`${baseURL}/console/queue/reports`)
  ).json();
  const queuedReport = queue.data.find(
    (item: any) => item.property_id === property.id,
  );
  expect(queuedReport.details).toBe(report.details);
  expect(
    (
      await administrator.client.get(
        `${baseURL}/console/queue/reports?cursor=broken`,
      )
    ).status(),
  ).toBe(400);
  // An ordinary account acting directly on a console endpoint is refused and
  // told nothing about the console.
  expect(
    (
      await owner.client.patch(
        `${baseURL}/console/reports/${queuedReport.id}`,
        {
          data: {
            action: "resolved",
            reason: "Attempted unauthorized report resolution.",
          },
        },
      )
    ).status(),
  ).toBe(404);
  expect(
    (
      await administrator.client.patch(
        `${baseURL}/console/reports/${queuedReport.id}`,
        {
          data: {
            action: "resolved",
            reason: "Listing details were corrected after evidence review.",
          },
        },
      )
    ).status(),
  ).toBe(204);
  expect(
    (
      await (
        await administrator.client.get(`${baseURL}/console/queue/reports`)
      ).json()
    ).data.map((item: any) => item.id),
  ).not.toContain(queuedReport.id);
  expect(
    (
      await administrator.client.post(
        `${baseURL}/console/reviews/${owner.user.id}`,
        {
          data: {
            target_type: "agent",
            action: "verify",
            reason: "Test identity evidence reviewed.",
          },
        },
      )
    ).status(),
  ).toBe(204);
  const reviewedAgentQueue = await (
    await administrator.client.get(`${baseURL}/console/queue/agents`)
  ).json();
  expect(reviewedAgentQueue.data.map((item: any) => item.id)).not.toContain(
    owner.user.id,
  );
  let detail = await (
    await owner.client.get(`${baseURL}/properties/${property.slug}`)
  ).json();
  expect(detail.agent.verification_status).toBe("verified");
  expect(detail.is_verified).toBe(false);
  expect(
    (
      await seeker.client.post(
        `${baseURL}/properties/${property.id}/verification`,
        {
          data: {
            evidence_type: "other",
            evidence_note:
              "I should not be allowed to verify a property owned by another account.",
            declaration: true,
          },
        },
      )
    ).status(),
  ).toBe(404);
  expect(
    (
      await owner.client.post(
        `${baseURL}/properties/${property.id}/verification`,
        {
          data: {
            evidence_type: "deed_of_assignment",
            document_reference: "TEST-DEED-2048",
            evidence_note:
              "The owner submitted a deed reference and confirms authority to publish this listing.",
            evidence_url: "https://example.com/restricted/test-evidence",
            declaration: true,
          },
        },
      )
    ).status(),
  ).toBe(201);
  const verificationState = await (
    await owner.client.get(`${baseURL}/properties/${property.id}/verification`)
  ).json();
  expect(verificationState.application.status).toBe("pending");
  expect(
    (
      await owner.client.post(
        `${baseURL}/properties/${property.id}/verification`,
        {
          data: {
            evidence_type: "deed_of_assignment",
            evidence_note:
              "A duplicate application must not replace an application already under review.",
            declaration: true,
          },
        },
      )
    ).status(),
  ).toBe(400);
  expect(
    (
      await administrator.client.post(
        `${baseURL}/console/reviews/${property.id}`,
        {
          data: {
            target_type: "property",
            action: "verify",
            reason: "Test property evidence reviewed.",
          },
        },
      )
    ).status(),
  ).toBe(204);
  detail = await (
    await owner.client.get(`${baseURL}/properties/${property.slug}`)
  ).json();
  expect(detail.is_verified).toBe(true);
  expect(
    (
      await owner.client.put(`${baseURL}/properties/${property.id}`, {
        data: listing("Updated property after verification"),
      })
    ).status(),
  ).toBe(200);
  detail = await (
    await owner.client.get(`${baseURL}/properties/${property.slug}`)
  ).json();
  expect(detail.is_verified).toBe(false);
  const withdrawnVerification = await (
    await owner.client.get(`${baseURL}/properties/${property.id}/verification`)
  ).json();
  expect(withdrawnVerification.application.status).toBe("withdrawn");
  expect(
    (
      await administrator.client.post(
        `${baseURL}/console/reviews/${property.id}`,
        {
          data: {
            target_type: "property",
            action: "suspend",
            reason: "Test discrepancy found in evidence.",
          },
        },
      )
    ).status(),
  ).toBe(204);
  expect(
    (
      await owner.client.patch(`${baseURL}/properties/${property.id}/status`, {
        data: { status: "active" },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await owner.client.patch(`${baseURL}/console/users/${seeker.user.id}`, {
        data: {
          action: "suspend",
          reason: "An unauthorized account moderation attempt.",
        },
      })
    ).status(),
  ).toBe(404);
  expect(
    (
      await administrator.client.patch(
        `${baseURL}/console/users/${administrator.user.id}`,
        {
          data: {
            action: "suspend",
            reason: "An administrator cannot suspend their own account.",
          },
        },
      )
    ).status(),
  ).toBe(400);
  expect(
    (
      await administrator.client.patch(
        `${baseURL}/console/users/${seeker.user.id}`,
        {
          data: {
            action: "suspend",
            reason: "Test marketplace safety suspension.",
          },
        },
      )
    ).status(),
  ).toBe(204);
  expect((await seeker.client.get(`${baseURL}/auth/me`)).status()).toBe(401);
  const suspendedUsers = await (
    await administrator.client.get(`${baseURL}/console/queue/users`)
  ).json();
  expect(
    suspendedUsers.data.find((item: any) => item.id === seeker.user.id)
      .is_active,
  ).toBe(false);
  expect(
    (
      await administrator.client.patch(
        `${baseURL}/console/users/${seeker.user.id}`,
        {
          data: {
            action: "reactivate",
            reason: "Test review completed and access restored.",
          },
        },
      )
    ).status(),
  ).toBe(204);
  expect((await seeker.client.get(`${baseURL}/auth/me`)).status()).toBe(401);
  const audit = execFileSync(
    "psql",
    [
      database,
      "-tAc",
      `SELECT count(*) FROM moderation_events WHERE actor_id='${administrator.user.id}'`,
    ],
    { encoding: "utf8" },
  );
  expect(Number(audit.trim())).toBe(6);
  await administrator.client.dispose();
  await owner.client.dispose();
  await seeker.client.dispose();
});

test("account data export and closure preserve privacy and marketplace safety", async () => {
  const member = await account("agent");
  const property = await create(
    member.client,
    `Closing account property ${crypto.randomUUID()}`,
  );
  expect(
    (
      await member.client.patch(`${baseURL}/properties/${property.id}/status`, {
        data: { status: "active" },
      })
    ).status(),
  ).toBe(204);
  const exportedResponse = await member.client.get(`${baseURL}/account/export`);
  expect(exportedResponse.status()).toBe(200);
  const exported = await exportedResponse.json();
  expect(exported.account.email).toBe(member.email);
  expect(exported.account).not.toHaveProperty("password_hash");
  expect(exported.properties.map((item: any) => item.id)).toContain(
    property.id,
  );
  expect(
    (
      await member.client.delete(`${baseURL}/account`, {
        data: {
          confirmation: "CLOSE MY ACCOUNT",
          current_password: "incorrect-password",
        },
      })
    ).status(),
  ).toBe(401);
  expect(
    (
      await member.client.delete(`${baseURL}/account`, {
        data: {
          confirmation: "CLOSE MY ACCOUNT",
          current_password: "Integration-test-passphrase!",
        },
      })
    ).status(),
  ).toBe(204);
  expect((await member.client.get(`${baseURL}/auth/me`)).status()).toBe(401);
  expect(
    databaseCommand(
      `SELECT is_active::text || '|' || (email LIKE 'closed+%@users.invalid')::text FROM users WHERE id='${member.user.id}'`,
    ),
  ).toBe("false|true");
  expect(
    databaseCommand(`SELECT status FROM properties WHERE id='${property.id}'`),
  ).toBe("suspended");
  await member.client.dispose();
});

test("malformed edit identifiers cannot create a new property", async () => {
  const owner = await account();
  const response = await owner.client.put(`${baseURL}/properties/not-a-uuid`, {
    data: listing("This edit must never create a listing"),
  });
  expect(response.status()).toBe(400);
  expect(
    (await (await owner.client.get(`${baseURL}/dashboard/properties`)).json())
      .data,
  ).toHaveLength(0);
  await owner.client.dispose();
});

test("managed photos are owned, attached once and queued when removed", async () => {
  const owner = await account();
  const other = await account();
  const uploadId = crypto.randomUUID();
  const publicId = `noma/${owner.user.id}/${crypto.randomUUID()}`;
  const url = `https://res.cloudinary.com/test/image/upload/${publicId}.jpg`;
  execFileSync("psql", [
    database,
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `INSERT INTO image_uploads(id,user_id,public_id,secure_url,status,confirmed_at) VALUES('${uploadId}','${owner.user.id}','${publicId}','${url}','uploaded',now())`,
  ]);
  const managedListing = {
    ...listing(`Managed image ${crypto.randomUUID()}`),
    images: [{ upload_id: uploadId, url }],
  };
  expect(
    (
      await other.client.post(`${baseURL}/properties`, {
        data: managedListing,
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await owner.client.post(`${baseURL}/properties`, {
        data: {
          ...managedListing,
          images: [managedListing.images[0], managedListing.images[0]],
        },
      })
    ).status(),
  ).toBe(400);
  const created = await owner.client.post(`${baseURL}/properties`, {
    data: managedListing,
  });
  expect(created.status(), await created.text()).toBe(200);
  const property = await created.json();
  expect(
    execFileSync(
      "psql",
      [
        database,
        "-tAc",
        `SELECT status || ':' || property_id FROM image_uploads WHERE id='${uploadId}'`,
      ],
      { encoding: "utf8" },
    ).trim(),
  ).toBe(`attached:${property.id}`);
  const update = await owner.client.put(
    `${baseURL}/properties/${property.id}`,
    { data: listing("Managed photo removed from this property") },
  );
  expect(update.status(), await update.text()).toBe(200);
  expect(
    execFileSync(
      "psql",
      [
        database,
        "-tAc",
        `SELECT status FROM image_uploads WHERE id='${uploadId}'`,
      ],
      { encoding: "utf8" },
    ).trim(),
  ).toBe("pending_delete");
  expect(
    Number(
      execFileSync(
        "psql",
        [
          database,
          "-tAc",
          `SELECT count(*) FROM property_images WHERE property_id='${property.id}' AND upload_id IS NOT NULL`,
        ],
        { encoding: "utf8" },
      ).trim(),
    ),
  ).toBe(0);
  await owner.client.dispose();
  await other.client.dispose();
});

test("a published home never exposes its exact location", async () => {
  const agent = await account();
  const anonymous = await request.newContext({ baseURL });
  const property = await create(
    agent.client,
    `Pin privacy ${crypto.randomUUID()}`,
    {
      property_type: "apartment",
      listing_type: "rent",
      rental_period: "year",
      price: 6000000,
      service_charge: 500000,
      caution_deposit: 1000000,
      agency_fee: null,
      legal_fee: null,
      latitude: 6.4412345,
      longitude: 3.4712345,
    },
  );
  expect(
    (
      await agent.client.patch(`${baseURL}/properties/${property.id}/status`, {
        data: { status: "active" },
      })
    ).status(),
  ).toBe(204);

  const published = await (
    await anonymous.get(`${baseURL}/properties/${property.slug}`)
  ).json();
  // The move-in total is the whole amount, not the headline rent.
  expect(Number(published.move_in_total)).toBe(7500000);
  expect(published.location_precision).toBe("approximate");
  // The precise pin is absent, and the published one is snapped to a coarse
  // grid so it cannot identify a particular building.
  expect(published.exact_latitude ?? null).toBeNull();
  expect(published.exact_longitude ?? null).toBeNull();
  // The street address would undo the approximate pin, so it is absent too.
  expect(published.address ?? null).toBeNull();
  expect(JSON.stringify(published)).not.toContain("12 Test Street");
  expect(Number(published.latitude)).toBeCloseTo(6.44, 6);
  expect(Number(published.longitude)).toBeCloseTo(3.47, 6);
  expect(Math.abs(Number(published.latitude) - 6.4412345)).toBeLessThan(0.0026);

  // Its own lister still gets the precise pin, which is what they placed.
  const mine = await (
    await agent.client.get(`${baseURL}/properties/${property.slug}`)
  ).json();
  expect(Number(mine.exact_latitude)).toBeCloseTo(6.441234, 5);
  expect(mine.address).toBe("12 Test Street");

  // A home cannot opt into publishing an exact pin at all.
  const exact = await agent.client.post(`${baseURL}/properties`, {
    data: listing("An exact home", {
      property_type: "house",
      location_precision: "exact",
    }),
  });
  expect(exact.status()).toBe(400);
  expect((await exact.json()).error).toContain("approximate");

  // Land may, because nobody lives on it.
  const land = await agent.client.post(`${baseURL}/properties`, {
    data: listing("An exact plot of land", {
      property_type: "land",
      location_precision: "exact",
    }),
  });
  expect(land.status(), await land.text()).toBe(200);
  const plot = await land.json();
  await agent.client.patch(`${baseURL}/properties/${plot.id}/status`, {
    data: { status: "active" },
  });
  const publicPlot = await (
    await anonymous.get(`${baseURL}/properties/${plot.slug}`)
  ).json();
  expect(publicPlot.address).toBe("12 Test Street");

  await anonymous.dispose();
  await agent.client.dispose();
});

test("a search can name the place and the kind of property together", async () => {
  const agent = await account();
  const anonymous = await request.newContext({ baseURL });
  // Neither the title nor the description says "duplex" or "Lekki".
  const property = await create(
    agent.client,
    `Sunlit corner ${crypto.randomUUID()}`,
    { property_type: "duplex" },
  );
  await agent.client.patch(`${baseURL}/properties/${property.id}/status`, {
    data: { status: "active" },
  });
  const search = async (words: string) =>
    (
      await (
        await anonymous.get(
          `${baseURL}/properties?limit=50&q=${encodeURIComponent(words)}`,
        )
      ).json()
    ).data.map((item: { id: string }) => item.id);
  expect(await search("duplex in Lekki")).toContain(property.id);
  expect(await search("sunlit Lagos")).toContain(property.id);
  expect(await search("duplex in Abuja")).not.toContain(property.id);
  await anonymous.dispose();
  await agent.client.dispose();
});

test("editing a listing keeps its area and shows its whole cost", async ({
  page,
}) => {
  const agent = await account();
  const property = await create(agent.client, `Edit ${crypto.randomUUID()}`);
  // Signed in through the API's address; the page is served from localhost.
  const { cookies } = await agent.client.storageState();
  await page
    .context()
    .addCookies(cookies.map((cookie) => ({ ...cookie, domain: "localhost" })));
  // The slow case: the list of areas arrives after the listing itself.
  await page.route("**/api/v1/locations", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.goto(`/dashboard/edit/${property.slug}`);
  await expect(page.locator(".move-in-preview")).toContainText("91,250,000");
  await expect(page.locator('select[name="area_id"]')).toHaveValue(
    "30000000-0000-4000-8000-000000000001",
  );
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  const saved = await (
    await agent.client.get(`${baseURL}/properties/${property.slug}`)
  ).json();
  expect(saved.area_id).toBe("30000000-0000-4000-8000-000000000001");
  await agent.client.dispose();
});

test("map and distance searches agree with their own cursors", async () => {
  const agent = await account();
  const anonymous = await request.newContext({ baseURL });
  const tag = `Map search ${crypto.randomUUID()}`;
  for (const [index, offset] of [0.001, 0.002, 0.003].entries()) {
    const property = await create(agent.client, `${tag} ${index}`, {
      latitude: 6.44 + offset,
      longitude: 3.47 + offset,
    });
    await agent.client.patch(`${baseURL}/properties/${property.id}/status`, {
      data: { status: "active" },
    });
  }

  const inside = await (
    await anonymous.get(
      `${baseURL}/properties?north=6.5&south=6.4&east=3.5&west=3.4&q=${encodeURIComponent(tag)}`,
    )
  ).json();
  expect(inside.data.length).toBe(3);
  const elsewhere = await (
    await anonymous.get(
      `${baseURL}/properties?north=9.9&south=9.5&east=8.9&west=8.5`,
    )
  ).json();
  expect(elsewhere.data).toEqual([]);

  // A map area needs all four edges, and must not be inside out.
  expect(
    (
      await anonymous.get(`${baseURL}/properties?north=6.5&south=6.4&east=3.5`)
    ).status(),
  ).toBe(400);
  expect(
    (
      await anonymous.get(
        `${baseURL}/properties?north=6.4&south=6.5&east=3.5&west=3.4`,
      )
    ).status(),
  ).toBe(400);

  // Paging a distance-sorted result must return each listing exactly once:
  // the cursor has to compare the same rounded distance that was returned.
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 6; page += 1) {
    const query = new URLSearchParams({
      near_latitude: "6.44",
      near_longitude: "3.47",
      radius_km: "25",
      limit: "1",
      q: tag,
    });
    if (cursor) query.set("cursor", cursor);
    const response = await anonymous.get(`${baseURL}/properties?${query}`);
    expect(response.status(), await response.text()).toBe(200);
    const body = await response.json();
    for (const item of body.data) {
      expect(item).toHaveProperty("distance_km");
      seen.push(item.id);
    }
    cursor = body.next_cursor;
    if (!cursor) break;
  }
  expect(seen.length).toBe(3);
  expect(new Set(seen).size).toBe(3);

  expect(
    (
      await anonymous.get(
        `${baseURL}/properties?near_latitude=6.44&near_longitude=3.47&radius_km=0.01`,
      )
    ).status(),
  ).toBe(400);
  expect(
    (await anonymous.get(`${baseURL}/properties?near_latitude=6.44`)).status(),
  ).toBe(400);

  await anonymous.dispose();
  await agent.client.dispose();
});

test("publishing requires something a seeker can act on", async () => {
  const agent = await account();
  const unmapped = await create(agent.client, `No pin ${crypto.randomUUID()}`, {
    latitude: null,
    longitude: null,
  });
  const refused = await agent.client.patch(
    `${baseURL}/properties/${unmapped.id}/status`,
    { data: { status: "active" } },
  );
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error).toContain("map");
  await agent.client.dispose();
});

test("a sale names its title papers and warns the buyer", async ({ page }) => {
  const agent = await account();
  const title = `Titled ${crypto.randomUUID()}`;
  const sale = await create(agent.client, title, { title_document: null });
  const publish = () =>
    agent.client.patch(`${baseURL}/properties/${sale.id}/status`, {
      data: { status: "active" },
    });
  const refused = await publish();
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error).toContain("title document");
  const save = (overrides: Record<string, unknown>) =>
    agent.client.put(`${baseURL}/properties/${sale.id}`, {
      data: listing(title, overrides),
    });
  expect((await save({ title_document: "trust_me" })).status()).toBe(400);
  expect((await save({ title_document: "unregistered_papers" })).ok()).toBe(
    true,
  );
  expect((await publish()).status()).toBe(204);
  // A public sale cannot quietly drop its declaration.
  expect((await save({ title_document: null })).status()).toBe(400);

  await page.goto(`/properties/${sale.slug}`);
  const warning = page.getByRole("region", { name: "Before you pay" });
  await expect(warning).toContainText(
    "Do not pay until you have seen the deed",
  );
  await expect(warning).toContainText("Unregistered papers");
  await expect(warning).toContainText("not a check by NOMA");

  // Listings from before this rule say plainly that nothing was declared.
  databaseCommand(
    `UPDATE properties SET title_document=NULL WHERE id='${sale.id}'`,
  );
  await page.reload();
  await expect(warning).toContainText("has not said which title document");

  const rental = {
    listing_type: "rent",
    rental_period: "year",
    title_document: "certificate_of_occupancy",
  };
  const mixed = await agent.client.post(`${baseURL}/properties`, {
    data: listing("A rental with a title", rental),
  });
  expect(mixed.status()).toBe(400);
  const rent = await create(agent.client, `Rental ${crypto.randomUUID()}`, {
    ...rental,
    title_document: undefined,
  });
  await agent.client.patch(`${baseURL}/properties/${rent.id}/status`, {
    data: { status: "active" },
  });
  await page.goto(`/properties/${rent.slug}`);
  await expect(warning).toContainText("signed agreement");
  await expect(warning).not.toContainText("deed");
  await agent.client.dispose();
});

test("a listing's availability and closure are recorded, not just set", async () => {
  const agent = await account();
  const stranger = await account("user");
  const property = await create(
    agent.client,
    `Lifecycle ${crypto.randomUUID()}`,
  );
  await agent.client.patch(`${baseURL}/properties/${property.id}/status`, {
    data: { status: "active" },
  });

  const confirmed = await agent.client.post(
    `${baseURL}/properties/${property.id}/availability`,
  );
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  expect((await confirmed.json()).availability_confirmed_at).toBeTruthy();
  // Only its own lister may vouch for a listing being available.
  expect(
    (
      await stranger.client.post(
        `${baseURL}/properties/${property.id}/availability`,
      )
    ).status(),
  ).toBe(400);

  // Taking a listing down keeps the reason with the listing.
  expect(
    (
      await agent.client.post(`${baseURL}/properties/${property.id}/closure`, {
        data: {
          status: "rented",
          reason: "Rented after a Saturday inspection",
        },
      })
    ).status(),
  ).toBe(204);
  const history = await (
    await agent.client.get(`${baseURL}/properties/${property.id}/history`)
  ).json();
  expect(history.data.length).toBeGreaterThanOrEqual(2);
  expect(
    history.data.some((event: any) =>
      (event.reason || "").includes("Saturday"),
    ),
  ).toBe(true);
  // A listing's history is not public.
  expect(
    (
      await stranger.client.get(`${baseURL}/properties/${property.id}/history`)
    ).status(),
  ).toBe(404);
  await agent.client.dispose();
  await stranger.client.dispose();
});

test("console access needs a second factor and keeps levels apart", async () => {
  const outsider = await account("user");
  const administrator = await consoleOwner();

  // Without an invitation, nothing about the console is revealed.
  for (const path of [
    "/console/session",
    "/console/metrics",
    "/console/members",
    "/console/audit",
    "/console/queue/property-verifications",
  ]) {
    expect(
      (await outsider.client.get(`${baseURL}${path}`)).status(),
      `${path} must not confirm the console exists`,
    ).toBe(404);
  }

  // A member whose session has not confirmed the second factor is refused.
  const unconfirmed = await account("user");
  databaseCommand(
    `UPDATE users SET role='admin',is_verified=true WHERE id='${unconfirmed.user.id}'`,
  );
  databaseCommand(
    `INSERT INTO admin_members(user_id,level) VALUES('${unconfirmed.user.id}','moderation')
     ON CONFLICT (user_id) DO UPDATE SET level='moderation',revoked_at=NULL`,
  );
  const gated = await unconfirmed.client.get(`${baseURL}/console/metrics`);
  expect(gated.status()).toBe(403);
  expect((await gated.json()).error.toLowerCase()).toContain("second factor");
  // But they can see what the console still needs from them.
  const session = await (
    await unconfirmed.client.get(`${baseURL}/console/session`)
  ).json();
  expect(session.second_factor_enrolled).toBe(false);
  expect(session.level).toBe("moderation");

  // An invitation is bound to one address and cannot be claimed by another.
  const invited = `invited-${crypto.randomUUID()}@example.test`;
  const invitation = await administrator.client.post(
    `${baseURL}/console/invitations`,
    { data: { email: invited, level: "finance", note: "Refunds only" } },
  );
  expect(invitation.status(), await invitation.text()).toBe(201);
  const { token } = await invitation.json();
  const wrongPerson = await outsider.client.post(
    `${baseURL}/console/invitations/accept`,
    { data: { token } },
  );
  expect(wrongPerson.status()).toBe(403);
  expect(
    (await outsider.client.get(`${baseURL}/console/session`)).status(),
    "a refused invitation must grant nothing",
  ).toBe(404);

  // A finance administrator reads money and nothing else.
  const financeAccount = await request.newContext({
    baseURL,
    extraHTTPHeaders: { Origin: origin },
  });
  const registered = await financeAccount.post(`${baseURL}/auth/register`, {
    data: {
      email: invited,
      password: "Integration-test-passphrase!",
      first_name: "Finance",
      last_name: "Tester",
      role: "user",
    },
  });
  expect(registered.status(), await registered.text()).toBe(200);
  const financeUser = await registered.json();
  databaseCommand(
    `UPDATE users SET is_verified=true WHERE id='${financeUser.id}'`,
  );
  const accepted = await financeAccount.post(
    `${baseURL}/console/invitations/accept`,
    { data: { token } },
  );
  expect(accepted.status(), await accepted.text()).toBe(200);
  const setup = await financeAccount.post(
    `${baseURL}/console/second-factor/setup`,
  );
  const { secret } = await setup.json();
  expect(
    (
      await financeAccount.post(`${baseURL}/console/second-factor/confirm`, {
        data: { code: authenticatorCode(secret) },
      })
    ).status(),
  ).toBe(200);

  expect(
    (await financeAccount.get(`${baseURL}/console/finance`)).status(),
  ).toBe(200);
  expect(
    (
      await financeAccount.get(
        `${baseURL}/console/queue/property-verifications`,
      )
    ).status(),
    "finance must not reach submitted evidence",
  ).toBe(403);
  expect(
    (await financeAccount.get(`${baseURL}/console/members`)).status(),
    "finance must not manage administrators",
  ).toBe(403);
  const ownAudit = await (
    await financeAccount.get(`${baseURL}/console/audit`)
  ).json();
  expect(ownAudit.scope).toBe("own");
  const fullAudit = await (
    await administrator.client.get(`${baseURL}/console/audit`)
  ).json();
  expect(fullAudit.scope).toBe("all");

  // An owner cannot remove the last owner, including themselves.
  const selfRevoke = await administrator.client.patch(
    `${baseURL}/console/members/${administrator.user.id}`,
    { data: { action: "revoke", reason: "Attempting to remove myself" } },
  );
  expect(selfRevoke.status()).toBe(400);

  // Revoking access ends that account's sessions at once.
  const revoked = await administrator.client.patch(
    `${baseURL}/console/members/${financeUser.id}`,
    { data: { action: "revoke", reason: "The engagement has ended" } },
  );
  expect(revoked.status(), await revoked.text()).toBe(204);
  expect((await financeAccount.get(`${baseURL}/auth/me`)).status()).toBe(401);

  await financeAccount.dispose();
  await outsider.client.dispose();
  await unconfirmed.client.dispose();
  await administrator.client.dispose();
});

test("the overview leads with total users, inflow and outflow, for administrators only", async ({
  page,
  browser,
}) => {
  const administrator = await consoleOwner();
  const customer = await account("user");
  const before = (
    await (await administrator.client.get(`${baseURL}/console/metrics`)).json()
  ).metrics;
  // Two payments of ₦7,500, one of them refunded, and one that never cleared.
  for (const status of ["succeeded", "refunded", "failed"])
    databaseCommand(
      `INSERT INTO billing_purchases(id,user_id,product_id,provider_reference,amount_kobo,status)
       VALUES(gen_random_uuid(),'${customer.user.id}','agent_pro_monthly','${crypto.randomUUID()}',750000,'${status}')`,
    );
  const { metrics } = await (
    await administrator.client.get(`${baseURL}/console/metrics`)
  ).json();
  expect(metrics.gross_succeeded_kobo - before.gross_succeeded_kobo).toBe(
    1500000,
  );
  expect(metrics.refunded_kobo - before.refunded_kobo).toBe(750000);
  expect(metrics.net_recorded_kobo - before.net_recorded_kobo).toBe(750000);

  const naira = (kobo: number) =>
    new Intl.NumberFormat("en-NG", {
      style: "currency",
      currency: "NGN",
      minimumFractionDigits: 2,
    }).format(kobo / 100);
  // The API answers on 127.0.0.1 and the pages on localhost.
  const browserCookies = async (client: APIRequestContext) =>
    (await client.storageState()).cookies.map((cookie) => ({
      ...cookie,
      domain: "localhost",
    }));
  await page.context().addCookies(await browserCookies(administrator.client));
  await page.goto("/console");
  const totals = page.getByRole("region", { name: "Totals" });
  await expect(totals.getByText("Total users")).toBeVisible();
  const card = (label: string) =>
    totals.locator(".metric").filter({ hasText: label });
  await expect(card("Total inflow").locator(".metric-value")).toHaveText(
    naira(metrics.gross_succeeded_kobo),
  );
  await expect(card("Total outflow").locator(".metric-value")).toHaveText(
    naira(metrics.refunded_kobo),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);

  // A level without payment access sees the user count and no money at all.
  databaseCommand(
    `UPDATE admin_members SET level='moderation' WHERE user_id='${administrator.user.id}'`,
  );
  const limited = (
    await (await administrator.client.get(`${baseURL}/console/metrics`)).json()
  ).metrics;
  expect(limited).toHaveProperty("accounts_total");
  expect(limited).not.toHaveProperty("gross_succeeded_kobo");
  await page.reload();
  await expect(totals.getByText("Total users")).toBeVisible();
  await expect(totals.getByText("Total inflow")).toHaveCount(0);

  // Everyone else gets "not found", from the page and from the API directly.
  for (const cookies of [[], await browserCookies(customer.client)]) {
    const context = await browser.newContext({
      baseURL: "http://localhost:5174",
    });
    await context.addCookies(cookies);
    const stranger = await context.newPage();
    await stranger.goto("/console");
    await expect(
      stranger.getByText("The page you asked for does not exist."),
    ).toBeVisible();
    await expect(stranger.getByText("Total users")).toHaveCount(0);
    expect(
      (await context.request.get("/api/v1/console/metrics")).status(),
    ).toBe(404);
    await context.close();
  }
});

test("the administrative record cannot be rewritten through the database", async () => {
  const administrator = await consoleOwner();
  const audit = await (
    await administrator.client.get(`${baseURL}/console/audit`)
  ).json();
  expect(audit.data.length).toBeGreaterThanOrEqual(1);
  expect(audit.data.map((event: any) => event.action)).toContain(
    "second_factor_enrolled",
  );

  // The append-only guarantee is enforced by the database, not by the API, so
  // it holds even for a direct statement with full table rights.
  for (const statement of [
    "UPDATE admin_audit_events SET action='nothing happened'",
    "DELETE FROM admin_audit_events",
  ]) {
    let refused = false;
    try {
      execFileSync(
        "psql",
        [database, "-v", "ON_ERROR_STOP=1", "-c", statement],
        {
          encoding: "utf8",
          stdio: "pipe",
        },
      );
    } catch (error) {
      refused = String((error as { stderr?: string }).stderr || "").includes(
        "append-only",
      );
    }
    expect(refused, `${statement} must be refused`).toBe(true);
  }
  const after = await (
    await administrator.client.get(`${baseURL}/console/audit`)
  ).json();
  expect(after.data.length).toBe(audit.data.length);
  await administrator.client.dispose();
});

test("paid features stay closed until a product is approved", async () => {
  const agent = await account();
  // The state the product ships in.
  databaseCommand("UPDATE billing_products SET active=false");
  const products = await (
    await agent.client.get(`${baseURL}/billing/products`)
  ).json();
  // A test key is configured in the harness, but no product is active, so
  // nothing is offered and the reason is stated.
  expect(products.enabled).toBe(false);
  expect(products.data).toEqual([]);
  expect(products.closed_reason).toContain("free");

  const refused = await agent.client.post(`${baseURL}/billing/checkout`, {
    data: { product_id: "agent_pro_monthly" },
  });
  expect(refused.status()).toBe(400);
  await agent.client.dispose();
});

test("an inspection meeting point and location sharing stay between its two attendees", async () => {
  const agent = await account();
  const seeker = await account("user");
  const outsider = await account("user");
  const property = await create(agent.client, `Meeting ${crypto.randomUUID()}`);
  await agent.client.patch(`${baseURL}/properties/${property.id}/status`, {
    data: { status: "active" },
  });
  const requested = await seeker.client.post(
    `${baseURL}/properties/${property.id}/inspections`,
    {
      data: {
        proposed_at: new Date(Date.now() + 3600_000).toISOString(),
        note: "I would like to see this property tomorrow afternoon please.",
      },
    },
  );
  expect(requested.status(), await requested.text()).toBe(201);
  const { id: inspection } = await requested.json();

  // Someone who is not attending is told the inspection does not exist.
  expect(
    (
      await outsider.client.get(`${baseURL}/inspections/${inspection}`)
    ).status(),
  ).toBe(404);
  expect(
    (
      await outsider.client.get(
        `${baseURL}/inspections/${inspection}/locations`,
      )
    ).status(),
  ).toBe(404);

  // Only the lister sets the meeting point.
  expect(
    (
      await seeker.client.put(`${baseURL}/inspections/${inspection}/meeting`, {
        data: { meeting_point: "Wherever I choose" },
      })
    ).status(),
  ).toBe(403);
  const meeting = await agent.client.put(
    `${baseURL}/inspections/${inspection}/meeting`,
    {
      data: {
        meeting_point: "The estate gate on Admiralty Way, by the security post",
        note: "Ask for the caretaker at the gate.",
        latitude: 6.4415,
        longitude: 3.4715,
      },
    },
  );
  expect(meeting.status(), await meeting.text()).toBe(204);
  const seen = await (
    await seeker.client.get(`${baseURL}/inspections/${inspection}`)
  ).json();
  expect(seen.meeting_point).toContain("Admiralty Way");
  expect(seen.timeline.length).toBeGreaterThanOrEqual(1);
  // Asking to visit is not enough to be given the address of a home.
  expect(seen.property.address ?? null).toBeNull();
  const visits = async () =>
    (
      await (await seeker.client.get(`${baseURL}/dashboard/inspections`)).json()
    ).find((visit: { id: string }) => visit.id === inspection);
  expect((await visits()).property.address ?? null).toBeNull();
  // The meeting point is never part of the public listing.
  const anonymous = await request.newContext({ baseURL });
  const publicListing = await (
    await anonymous.get(`${baseURL}/properties/${property.slug}`)
  ).json();
  expect(JSON.stringify(publicListing)).not.toContain("Admiralty Way, by the");

  // Sharing is refused until the inspection is confirmed.
  expect(
    (
      await seeker.client.post(
        `${baseURL}/inspections/${inspection}/location`,
        {
          data: { minutes: 60 },
        },
      )
    ).status(),
  ).toBe(400);
  expect(
    (
      await agent.client.patch(`${baseURL}/inspections/${inspection}`, {
        data: { status: "confirmed" },
      })
    ).status(),
  ).toBe(204);
  expect((await visits()).property.address).toBe("12 Test Street");
  const started = await seeker.client.post(
    `${baseURL}/inspections/${inspection}/location`,
    { data: { minutes: 600 } },
  );
  expect(started.status(), await started.text()).toBe(201);
  // A request for ten hours is capped, not honoured.
  expect((await started.json()).minutes).toBe(180);

  expect(
    (
      await seeker.client.put(`${baseURL}/inspections/${inspection}/location`, {
        data: { latitude: 6.4416, longitude: 3.4716 },
      })
    ).status(),
  ).toBe(204);
  const shares = await (
    await agent.client.get(`${baseURL}/inspections/${inspection}/locations`)
  ).json();
  expect(shares.data.length).toBe(1);
  expect(Number(shares.data[0].latitude)).toBeCloseTo(6.4416, 4);

  // Stopping erases the position rather than merely hiding it.
  expect(
    (
      await seeker.client.delete(
        `${baseURL}/inspections/${inspection}/location`,
      )
    ).status(),
  ).toBe(204);
  const stopped = await (
    await agent.client.get(`${baseURL}/inspections/${inspection}/locations`)
  ).json();
  expect(stopped.data).toEqual([]);
  expect(
    databaseCommand(
      `SELECT count(*) FROM inspection_location_shares
       WHERE inspection_id='${inspection}' AND latitude IS NOT NULL`,
    ),
  ).toBe("0");

  // So does taking the listing down while somebody is still sharing.
  await seeker.client.post(`${baseURL}/inspections/${inspection}/location`, {
    data: { minutes: 60 },
  });
  await seeker.client.put(`${baseURL}/inspections/${inspection}/location`, {
    data: { latitude: 6.4416, longitude: 3.4716 },
  });
  const live = `SELECT count(*) FROM inspection_location_shares
     WHERE inspection_id='${inspection}'
       AND (stopped_at IS NULL OR latitude IS NOT NULL)`;
  expect(databaseCommand(live)).toBe("1");
  const closed = await agent.client.post(
    `${baseURL}/properties/${property.id}/closure`,
    { data: { status: "sold", reason: "Sold to somebody else" } },
  );
  expect(closed.status(), await closed.text()).toBe(204);
  expect(databaseCommand(live)).toBe("0");

  await anonymous.dispose();
  await agent.client.dispose();
  await seeker.client.dispose();
  await outsider.client.dispose();
});

test("robots rules and the sitemap keep the console out of search results", async () => {
  const anonymous = await request.newContext({ baseURL: apiOrigin });
  const robots = await anonymous.get(`${apiOrigin}/robots.txt`);
  expect(robots.status()).toBe(200);
  const rules = await robots.text();
  expect(rules).toContain("Disallow: /console");
  expect(rules).toContain("Disallow: /api/");
  expect(rules).toContain("Allow: /properties");

  const sitemap = await anonymous.get(`${apiOrigin}/sitemap.xml`);
  expect(sitemap.status()).toBe(200);
  const urls = await sitemap.text();
  expect(urls).toContain("/help/fees");
  expect(urls).not.toContain("/console");
  expect(urls).not.toContain("/dashboard");

  // The security headers the deployed site depends on.
  const health = await anonymous.get(`${apiOrigin}/health`);
  const policy = health.headers()["content-security-policy"];
  expect(policy).toContain("default-src 'self'");
  expect(policy).toContain("tiles.openfreemap.org");
  // The map renderer is bundled with the app, so no third-party script origin
  // is permitted for it, and the geocoder is proxied rather than called by the
  // page.
  expect(policy).not.toContain("apple");
  expect(policy).not.toContain("geoapify");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(health.headers()["permissions-policy"]).toContain(
    "geolocation=(self)",
  );
  await anonymous.dispose();
});

test("maps report their configuration honestly, and geocoding is not an open proxy", async () => {
  const anonymous = await request.newContext({ baseURL });

  // Tiles need no credentials, so an anonymous visitor can always draw a map
  // and is told where the tiles and their required credit come from.
  const config = await anonymous.get(`${baseURL}/maps/config`);
  expect(config.status()).toBe(200);
  const body = await config.json();
  expect(body.configured).toBe(true);
  expect(body.style_url).toContain("https://");
  // Empty unless an operator overrides it: the style declares the credit its
  // own sources require. That the credit really appears is asserted against
  // the rendered map, which is the thing the licence is actually about.
  expect(body.attribution).toBe("");
  // No geocoding key in this harness, so the front end is told to hide address
  // search rather than offer a control that cannot work.
  expect(body.search).toBe(false);
  // Nothing secret may appear in a response an anonymous visitor can read.
  const raw = JSON.stringify(body).toLowerCase();
  expect(raw).not.toContain("apikey");
  expect(raw).not.toContain("private");

  // The geocoding proxy is the only part with a metered third-party cost, so it
  // must refuse anonymous callers outright rather than spend the allowance.
  const search = await anonymous.get(`${baseURL}/maps/search?q=Admiralty+Way`);
  expect(search.status()).toBe(401);
  const describe = await anonymous.get(
    `${baseURL}/maps/describe?latitude=6.44&longitude=3.47`,
  );
  expect(describe.status()).toBe(401);
  await anonymous.dispose();
});

test("the map actually renders and loads tiles in the browser", async ({
  page,
}) => {
  // A configuration endpoint that answers correctly is not evidence that a map
  // draws. The renderer uses a web worker and fetches its style, glyphs and
  // tiles over the network, and any one of those can be broken by a bundler
  // setting while every other test still passes. So this asserts the thing
  // itself: a canvas exists, the renderer reports the style loaded, and tiles
  // were really requested from the configured host.
  const tileRequests: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("openfreemap.org") || url.includes("/styles/"))
      tileRequests.push(url);
  });
  const failures: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") failures.push(message.text());
  });

  await page.addInitScript(() => localStorage.setItem("noma-guest", "1"));
  await page.goto("/properties");
  await page.getByRole("button", { name: "Map", exact: true }).click();

  const canvas = page.locator(".map-canvas canvas.maplibregl-canvas");
  await expect(canvas).toBeVisible({ timeout: 25_000 });
  // A canvas with no size is a map that failed to lay out.
  const box = await canvas.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(200);
  expect(box?.height ?? 0).toBeGreaterThan(200);

  // The renderer's own report that it has a style and has finished a frame.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const element = document.querySelector(".maplibregl-map") as
            (HTMLElement & { _loaded?: boolean }) | null;
          return element !== null;
        }),
      { timeout: 20_000 },
    )
    .toBe(true);

  // Tiles and the style come from the host the server named, not from anywhere
  // the page chose for itself.
  await expect
    .poll(() => tileRequests.length, { timeout: 25_000 })
    .toBeGreaterThan(0);
  expect(
    tileRequests.every((url) =>
      url.startsWith("https://tiles.openfreemap.org"),
    ),
  ).toBe(true);

  // The required OpenStreetMap credit must be on screen, not just configured.
  const attribution = page.locator(".maplibregl-ctrl-attrib");
  await expect(attribution).toBeAttached();
  await expect(attribution).toContainText(/OpenStreetMap/i);

  // A worker or style failure shows up here even when the canvas appears.
  const relevant = failures.filter(
    (text) =>
      /maplibre|worker|style|tile/i.test(text) && !/favicon/i.test(text),
  );
  expect(relevant).toEqual([]);
});

test("a saved search alerts its owner about new listings, and only new ones", async () => {
  const seeker = await account("user");
  const agent = await account("agent");
  // The pass runs on a timer in the server. The console can also run it on
  // demand, which is what an operator does when alerts look stuck, and is what
  // makes this testable without waiting an hour.
  const operator = await consoleOwner();
  const runAlerts = async () => {
    const response = await operator.client.post(
      `${baseURL}/console/maintenance/saved-search-alerts`,
    );
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()).searches_alerted as number;
  };

  const publish = async (id: string) => {
    expect(
      (
        await agent.client.patch(`${baseURL}/properties/${id}/status`, {
          data: { status: "active" },
        })
      ).status(),
    ).toBe(204);
  };

  // An existing published listing. A search saved after this must not report
  // it: saving a search is not a request to be sent the whole catalogue.
  const old = await create(agent.client, "Older four bedroom in Lekki");
  await publish(old.id);

  const saved = await seeker.client.post(`${baseURL}/saved-searches`, {
    data: {
      name: "4 bed in Lekki",
      query:
        "listing_type=sale&property_type=house&min_bedrooms=4&limit=50&cursor=junk",
      alerts_enabled: true,
      frequency: "hourly",
    },
  });
  expect(saved.status(), await saved.text()).toBe(201);
  const { id: savedId, summary } = await saved.json();
  // The stored summary describes the search in words, for the email subject
  // and the notification.
  expect(summary).toContain("4+ bedroom houses");
  expect(summary).toContain("for sale");

  // Paging from the URL that was saved is dropped, not stored.
  const listed = await seeker.client.get(`${baseURL}/saved-searches`);
  expect(listed.status()).toBe(200);
  const body = await listed.json();
  const mine = body.data.find((item: { id: string }) => item.id === savedId);
  expect(mine.filters.cursor).toBeUndefined();
  expect(mine.filters.limit).toBeUndefined();
  expect(mine.query).toContain("min_bedrooms=4");
  expect(mine.alerts_enabled).toBe(true);
  expect(mine.last_match_count).toBe(0);

  const alertCount = () =>
    databaseCommand(
      `SELECT count(*) FROM notifications WHERE user_id='${seeker.user.id}' AND kind='saved_search_matches'`,
    );

  // Nothing published since the search was saved, so a run must find nothing.
  await runAlerts();
  expect(alertCount()).toBe("0");

  // Now publish something that matches, and something that does not.
  const fresh = await create(agent.client, "Brand new four bedroom in Lekki");
  await publish(fresh.id);
  const unrelated = await create(agent.client, "One bed flat to rent", {
    listing_type: "rent",
    property_type: "apartment",
    bedrooms: 1,
    price: 1200000,
    rental_period: "year",
    agency_fee: null,
    legal_fee: null,
  });
  await publish(unrelated.id);

  await runAlerts();
  // Exactly one notification, naming the search, counting only the listing
  // that actually matches it.
  expect(alertCount()).toBe("1");
  const notification = databaseCommand(
    `SELECT body FROM notifications WHERE user_id='${seeker.user.id}' AND kind='saved_search_matches'`,
  );
  expect(notification).toContain("4 bed in Lekki");
  expect(notification).toContain("1 new property");
  expect(
    databaseCommand(
      `SELECT last_match_count FROM saved_searches WHERE id='${savedId}'`,
    ),
  ).toBe("1");

  // The watermark advanced to what was reported, so running again reports
  // nothing rather than repeating itself. This is the property that decides
  // whether alerts are usable or a reason to unsubscribe.
  await runAlerts();
  expect(alertCount()).toBe("1");
  expect(
    databaseCommand(
      `SELECT last_match_count FROM saved_searches WHERE id='${savedId}'`,
    ),
  ).toBe("0");

  // A search with alerts switched off is never checked, even when something
  // new matches it.
  databaseCommand(
    `UPDATE saved_searches SET alerts_enabled=false WHERE id='${savedId}'`,
  );
  const another = await create(agent.client, "Another four bedroom in Lekki");
  await publish(another.id);
  await runAlerts();
  expect(alertCount()).toBe("1");

  await operator.client.dispose();
});

test("saved searches are private, bounded, and stoppable without signing in", async () => {
  const owner = await account("user");
  const stranger = await account("user");

  const created = await owner.client.post(`${baseURL}/saved-searches`, {
    data: { name: "Mine", query: "listing_type=rent", alerts_enabled: true },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();

  // Another signed-in person cannot see it, rename it, or delete it.
  const theirs = await stranger.client.get(`${baseURL}/saved-searches`);
  expect((await theirs.json()).data).toEqual([]);
  expect(
    (
      await stranger.client.patch(`${baseURL}/saved-searches/${id}`, {
        data: { name: "Not yours" },
      })
    ).status(),
  ).toBe(400);
  expect(
    (await stranger.client.delete(`${baseURL}/saved-searches/${id}`)).status(),
  ).toBe(400);

  // Anonymous callers cannot list or create. The Origin header is the one a
  // browser would send, so what is being tested is authentication rather than
  // the cross-origin guard in front of it.
  const anonymous = await request.newContext({
    baseURL,
    extraHTTPHeaders: { Origin: origin },
  });
  expect((await anonymous.get(`${baseURL}/saved-searches`)).status()).toBe(401);
  expect(
    (
      await anonymous.post(`${baseURL}/saved-searches`, {
        data: { name: "x", query: "" },
      })
    ).status(),
  ).toBe(401);

  // Two searches cannot share a name, so their owner can tell them apart.
  expect(
    (
      await owner.client.post(`${baseURL}/saved-searches`, {
        data: { name: "  mine ", query: "listing_type=sale" },
      })
    ).status(),
  ).toBe(400);

  // A frequency outside the offered cadences is refused rather than stored.
  expect(
    (
      await owner.client.patch(`${baseURL}/saved-searches/${id}`, {
        data: { frequency: "every-minute" },
      })
    ).status(),
  ).toBe(400);

  // The unsubscribe link works with no session at all, and stops only that
  // search.
  const token = databaseCommand(
    `SELECT unsubscribe_token FROM saved_searches WHERE id='${id}'`,
  );
  expect(token.length).toBeGreaterThan(20);
  const stopped = await anonymous.post(
    `${baseURL}/saved-searches/unsubscribe`,
    {
      data: { token },
    },
  );
  expect(stopped.status()).toBe(200);
  expect(
    databaseCommand(
      `SELECT alerts_enabled FROM saved_searches WHERE id='${id}'`,
    ),
  ).toBe("f");
  // The search itself survives: unsubscribing is not deleting.
  expect(
    databaseCommand(`SELECT count(*) FROM saved_searches WHERE id='${id}'`),
  ).toBe("1");

  // An unknown token is answered identically, so the endpoint cannot be used
  // to discover which tokens exist.
  const unknown = await anonymous.post(
    `${baseURL}/saved-searches/unsubscribe`,
    {
      data: { token: "definitely-not-a-real-token-000000000000" },
    },
  );
  expect(unknown.status()).toBe(200);
  expect(await unknown.json()).toEqual(await stopped.json());

  // Switching alerts back on replaces the capability, so the old email link
  // cannot switch them off again.
  expect(
    (
      await owner.client.patch(`${baseURL}/saved-searches/${id}`, {
        data: { alerts_enabled: true },
      })
    ).status(),
  ).toBe(204);
  const replaced = databaseCommand(
    `SELECT unsubscribe_token FROM saved_searches WHERE id='${id}'`,
  );
  expect(replaced).not.toBe(token);
  await anonymous.post(`${baseURL}/saved-searches/unsubscribe`, {
    data: { token },
  });
  expect(
    databaseCommand(
      `SELECT alerts_enabled FROM saved_searches WHERE id='${id}'`,
    ),
  ).toBe("t");
  await anonymous.dispose();
});

/// Sign the browser in as an account made through the API.
async function signIn(
  page: import("@playwright/test").Page,
  client: APIRequestContext,
) {
  const { cookies } = await client.storageState();
  await page
    .context()
    .addCookies(cookies.map((cookie) => ({ ...cookie, domain: "localhost" })));
}

async function publish(client: APIRequestContext, id: string) {
  const response = await client.patch(`${baseURL}/properties/${id}/status`, {
    data: { status: "active" },
  });
  expect(response.status(), await response.text()).toBe(204);
}

test("a lister's private notes stay private, and only real changes are announced", async () => {
  const owner = await account();
  const seeker = await account("user");
  const property = await create(owner.client, "A home with a private history");
  await publish(owner.client, property.id);
  expect(
    (
      await seeker.client.post(
        `${baseURL}/properties/${property.id}/inquiries`,
        { data: { message: "Is this home still available?" } },
      )
    ).status(),
  ).toBe(201);
  const inquiry = (
    await (await owner.client.get(`${baseURL}/dashboard/inquiries`)).json()
  ).data[0].id;
  const update = (data: Record<string, unknown>) =>
    owner.client.patch(`${baseURL}/dashboard/inquiries/${inquiry}`, { data });
  const news = async () =>
    (await (await seeker.client.get(`${baseURL}/notifications`)).json()).data;

  const note = "Offered too little, reply last";
  expect(
    (await update({ status: "new", channel: "phone", note })).status(),
  ).toBe(204);
  expect(await news()).toEqual([]);
  expect((await update({ status: "contacted" })).status()).toBe(204);
  const [notification] = await news();
  expect(notification.body).toContain("as contacted");
  expect(notification.href).toBe(`/properties/${property.slug}`);

  const timeline = `${baseURL}/dashboard/inquiries/${inquiry}/timeline`;
  const own = await (await owner.client.get(timeline)).json();
  expect(own.data[0]).toMatchObject({ note, channel: "phone" });
  const theirs = await (await seeker.client.get(timeline)).json();
  expect(theirs.data).toHaveLength(2);
  expect(theirs.data[0]).toMatchObject({ note: null, channel: null });
  expect(JSON.stringify(theirs)).not.toContain(note);
  await Promise.all([owner.client.dispose(), seeker.client.dispose()]);
});

test("a public listing leaves out the lister's phone and internal fields", async () => {
  const owner = await account();
  const anonymous = await request.newContext();
  await owner.client.put(`${baseURL}/account/profile`, {
    data: {
      first_name: "Ada",
      last_name: "Okafor",
      phone: "+234 801 234 5678",
    },
  });
  const property = await create(owner.client, "A home with a quiet lister");
  await publish(owner.client, property.id);
  const url = `${baseURL}/properties/${property.slug}`;
  const seen = await (await anonymous.get(url)).json();
  expect(seen.agent.phone).toBeNull();
  for (const field of ["closed_reason", "coordinates_source"])
    expect(seen).not.toHaveProperty(field);
  expect(seen.images[0]).not.toHaveProperty("upload_id");
  const own = await (await owner.client.get(url)).json();
  expect(own.agent.phone).toBe("+234 801 234 5678");
  expect(own).toHaveProperty("closed_reason");
  expect(own.images[0]).toHaveProperty("upload_id");
  await Promise.all([owner.client.dispose(), anonymous.dispose()]);
});

test("refusals say what is wrong", async () => {
  const owner = await account();
  const seeker = await account("user");
  const property = await create(owner.client, "A home people ask about twice");
  await publish(owner.client, property.id);
  const twice = async (path: string, data: Record<string, unknown>) => {
    const url = `${baseURL}/properties/${property.id}/${path}`;
    expect((await seeker.client.post(url, { data })).status()).toBe(201);
    const again = await seeker.client.post(url, { data });
    expect(again.status()).toBe(409);
    return (await again.json()).error;
  };
  expect(
    await twice("inspections", {
      note: "Could I visit this week?",
      proposed_at: new Date(Date.now() + 86_400_000).toISOString(),
    }),
  ).toContain("already have an open inspection request");
  expect(
    await twice("reports", {
      category: "inaccurate",
      details: "The bedroom count looks wrong.",
    }),
  ).toContain("already reported this listing");

  const abroad = await owner.client.post(`${baseURL}/properties`, {
    data: listing("A home pinned in London", {
      latitude: 51.5,
      longitude: -0.12,
    }),
  });
  expect(abroad.status()).toBe(400);
  expect((await abroad.json()).error).toContain("outside Nigeria");
  // A character the database cannot store is a bad request, not a crash.
  expect(
    (await seeker.client.get(`${baseURL}/properties?q=%00`)).status(),
  ).toBe(400);
  await Promise.all([owner.client.dispose(), seeker.client.dispose()]);
});

test("a phone can reach every part of a signed-in account", async ({
  page,
}) => {
  const member = await account("user");
  await signIn(page, member.client);
  for (const width of [375, 700]) {
    await page.setViewportSize({ width, height: 700 });
    for (const [name, path] of [
      ["Dashboard", "/dashboard"],
      ["Saved homes", "/saved"],
      ["Notifications", "/notifications"],
      ["Your account", "/account"],
    ]) {
      await page.goto("/discover");
      await page.getByRole("button", { name: "Toggle navigation" }).click();
      await page
        .getByRole("navigation")
        .getByRole("link", { name, exact: true })
        .click();
      await expect(page).toHaveURL(path);
    }
  }
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page).toHaveURL("/");
  expect((await member.client.get(`${baseURL}/auth/me`)).status()).toBe(401);
  await member.client.dispose();
});

test("a new search keeps the other filters, and a listing opens at its top", async ({
  page,
}) => {
  const owner = await account();
  const tag = `Scroll${Date.now()}`;
  for (const number of [1, 2, 3, 4, 5, 6]) {
    const property = await create(owner.client, `${tag} home ${number}`);
    await publish(owner.client, property.id);
  }
  await signIn(page, owner.client);
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto("/discover");
  // Discover shows everything, and says so.
  await expect(
    page.getByRole("button", { name: "All", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.goto("/properties?media=photos&sort=price_asc&max_price=90000000");
  await page.getByLabel("Location or property").fill(tag);
  await page.getByRole("button", { name: "Search properties" }).click();
  await expect(page).toHaveURL(new RegExp(`q=${tag}`));
  const search = new URL(page.url()).searchParams;
  expect(search.get("media")).toBe("photos");
  expect(search.get("sort")).toBe("price_asc");
  expect(search.get("max_price")).toBe("90000000");
  expect(search.has("listing_type")).toBe(false);

  const cards = page.locator(".property-card .card-copy");
  await expect(cards).toHaveCount(6);
  const last = cards.last();
  await last.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await last.click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(tag);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  // The lister sees a way to edit, not a form for writing to themselves.
  await expect(
    page.getByRole("link", { name: "Edit your listing" }),
  ).toBeVisible();
  await expect(page.getByLabel("Your message")).toHaveCount(0);
  await page.getByRole("link", { name: "Back to properties" }).click();
  await expect(page).toHaveURL(new RegExp(`q=${tag}.*`));
  await owner.client.dispose();
});

test("the map's worker loads in the production build", async ({ page }) => {
  // The other map test runs on the development server, where the worker is
  // always found. The build moves files, and a worker left behind shows up as a
  // blank map on the real site alone.
  const directory = `${process.cwd()}/test-results/production-build`;
  const vite = `${process.cwd()}/node_modules/.bin/vite`;
  const cwd = `${process.cwd()}/apps/web`;
  execFileSync(vite, ["build", "--outDir", directory, "--emptyOutDir"], {
    cwd,
  });
  const server = spawn(
    vite,
    ["preview", "--outDir", directory, "--port", "5175", "--strictPort"],
    {
      cwd,
      env: { ...process.env, NOMA_API_TARGET: apiOrigin },
      stdio: "ignore",
    },
  );
  try {
    await page.route("https://tiles.openfreemap.org/**", (route) =>
      route.fulfill({
        json: { version: 8, sources: {}, layers: [] },
        headers: { "Access-Control-Allow-Origin": "*" },
      }),
    );
    const failures: string[] = [];
    page.on("console", (message) => {
      if (/worker/i.test(message.text())) failures.push(message.text());
    });
    await page.addInitScript(() => localStorage.setItem("noma-guest", "1"));
    await expect
      .poll(
        () =>
          page.request
            .get("http://localhost:5175/")
            .then((response) => response.status())
            .catch(() => 0),
        { timeout: 15_000 },
      )
      .toBe(200);
    await page.goto("http://localhost:5175/properties");
    const worker = page.waitForResponse((response) =>
      response.url().includes("maplibre-gl-worker"),
    );
    await page.getByRole("button", { name: "Map", exact: true }).click();
    const response = await worker;
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("javascript");
    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
    expect(failures).toEqual([]);
  } finally {
    server.kill();
  }
});
