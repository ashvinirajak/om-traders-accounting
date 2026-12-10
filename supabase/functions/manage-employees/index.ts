import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

type AdminClient = SupabaseClient<any, "public", "public", any, any>;

const allowedOrigins = new Set(["https://ashvinirajak.github.io", "http://localhost:3000", "http://127.0.0.1:5500"]);
const permissionKeys = ["sales", "purchase", "stock", "parties", "vouchers", "reports"];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const corsHeaders = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://ashvinirajak.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});
const jsonError = (message: string, status: number, headers: Record<string, string>) =>
  Response.json({ error: message }, { status, headers });

async function findExistingVerifiedUser(admin: AdminClient, email: string) {
  const perPage = 1000;
  for (let page = 1; page <= 100; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage });
    if (error) throw error;
    const users = data.users || [];
    const match = users.find((user) => (user.email || "").toLowerCase() === email);
    if (match) {
      if (!match.email_confirmed_at) {
        throw new Error("इस Email का अकाउंट मौजूद है, लेकिन Email verify नहीं हुआ है। पहले उस अकाउंट में Login करके Email verify करें।");
      }
      return match;
    }
    if (users.length < perPage) return null;
  }
  throw new Error("User lookup limit reached. कृपया सहायता से संपर्क करें।");
}

async function saveCompanyMembership(
  admin: AdminClient,
  businessId: string,
  userId: string,
  ownerId: string | null,
  email: string,
  role: "admin" | "employee",
  permissions: Record<string, boolean>,
) {
  const { error: memberError } = await admin.from("company_memberships").insert({
    business_id: businessId, user_id: userId, email, role, permissions, is_active: true,
  });
  if (memberError) throw new Error("Company membership save नहीं हुई: " + memberError.message);

  if (ownerId) {
    const { error: legacyError } = await admin.from("business_members").upsert({
      owner_id: ownerId, user_id: userId, email, role, permissions, is_active: true,
    }, { onConflict: "owner_id,user_id" });
    if (legacyError) {
      // Roll back the new membership so the two authorization stores cannot disagree.
      await admin.from("company_memberships").delete()
        .eq("business_id", businessId).eq("user_id", userId);
      throw new Error("Company membership compatibility update failed: " + legacyError.message);
    }
  }
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  const headers = corsHeaders(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return jsonError("Method not allowed", 405, headers);

  try {
    if (origin && !allowedOrigins.has(origin)) return jsonError("Origin not allowed", 403, headers);
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return jsonError("Login required", 401, headers);

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const siteUrl = Deno.env.get("APP_SITE_URL") || "https://ashvinirajak.github.io/om-traders-accounting/";
    if (!supabaseUrl || !anonKey || !serviceRoleKey) throw new Error("Supabase function secrets are incomplete.");

    const authClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: "Bearer " + token } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(token);
    if (authError || !authData.user) return jsonError("Invalid session", 401, headers);
    const actorId = authData.user.id;
    const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

    const body = await req.json();
    const action = String(body?.action || "");
    let businessId = typeof body?.business_id === "string" ? body.business_id : "";
    if (businessId && !uuidPattern.test(businessId)) return jsonError("Invalid company", 400, headers);

    // Backward-compatible default for the current single-company UI.
    if (!businessId) {
      const { data: business, error } = await admin.from("businesses")
        .select("id").eq("owner_id", actorId).maybeSingle();
      if (error) throw error;
      if (!business) return jsonError("Company not found. Select a company first.", 404, headers);
      businessId = business.id;
    }

    const { data: actorMembership, error: membershipError } = await admin.from("company_memberships")
      .select("role,is_active").eq("business_id", businessId).eq("user_id", actorId).maybeSingle();
    if (membershipError) throw membershipError;
    if (!actorMembership || actorMembership.is_active !== true || !["owner", "admin"].includes(actorMembership.role)) {
      return jsonError("इस कंपनी के कर्मचारी प्रबंधन की अनुमति नहीं है।", 403, headers);
    }
    const isOwner = actorMembership.role === "owner";

    if (action === "list") {
      const { data, error } = await admin.from("company_memberships")
        .select("user_id,email,role,permissions,is_active")
        .eq("business_id", businessId).neq("role", "owner").order("email", { ascending: true });
      if (error) throw error;
      return Response.json({ employees: data || [], business_id: businessId }, { headers });
    }

    if (action === "invite") {
      const email = String(body?.email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
        return jsonError("Valid employee email दर्ज करें।", 400, headers);
      }
      const requestedRole = String(body?.role || "employee");
      if (requestedRole !== "employee" && !(requestedRole === "admin" && isOwner)) {
        return jsonError("केवल Owner नया Admin बना सकता है।", 403, headers);
      }

      const { data: companyMembers, error: existingError } = await admin.from("company_memberships")
        .select("user_id,email").eq("business_id", businessId);
      if (existingError) throw existingError;
      if ((companyMembers || []).some((member) => (member.email || "").toLowerCase() === email)) {
        return jsonError("यह Email इस कंपनी में पहले से जुड़ा है।", 409, headers);
      }

      const supplied = body?.permissions && typeof body.permissions === "object" ? body.permissions : {};
      const permissions = Object.fromEntries(permissionKeys.map((key) => [key, supplied[key] === true]));
      const { data: business, error: businessError } = await admin.from("businesses")
        .select("owner_id").eq("id", businessId).maybeSingle();
      if (businessError) throw businessError;
      if (!business) return jsonError("Company not found.", 404, headers);

      // Existing verified accounts are attached to this company without sending a second invite.
      const existingUser = await findExistingVerifiedUser(admin, email);
      if (existingUser) {
        await saveCompanyMembership(admin, businessId, existingUser.id, business.owner_id, email,
          requestedRole as "admin" | "employee", permissions);
        return Response.json({ added_existing_user: true, business_id: businessId, role: requestedRole }, { headers });
      }

      const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
        redirectTo: siteUrl, data: { invited_by_company_id: businessId },
      });
      if (inviteError) throw inviteError;
      if (!invited.user?.id) throw new Error("Invitation created without a user ID.");

      await saveCompanyMembership(admin, businessId, invited.user.id, business.owner_id, email,
        requestedRole as "admin" | "employee", permissions);
      return Response.json({ invited: true, business_id: businessId, role: requestedRole }, { headers });
    }

    if (action === "activate" || action === "deactivate") {
      const userId = String(body?.user_id || "");
      if (!uuidPattern.test(userId) || userId === actorId) return jsonError("Invalid employee", 400, headers);
      const { data: member, error: lookupError } = await admin.from("company_memberships")
        .select("user_id,role,is_active").eq("business_id", businessId).eq("user_id", userId).maybeSingle();
      if (lookupError) throw lookupError;
      if (!member || member.role === "owner") return jsonError("Employee नहीं मिला।", 404, headers);
      if (member.role === "admin" && !isOwner) return jsonError("Admin access केवल Owner बदल सकता है।", 403, headers);

      const active = action === "activate";
      const { error } = await admin.from("company_memberships").update({ is_active: active })
        .eq("business_id", businessId).eq("user_id", userId).neq("role", "owner");
      if (error) throw error;
      const { data: business, error: businessError } = await admin.from("businesses")
        .select("owner_id").eq("id", businessId).maybeSingle();
      if (businessError) throw businessError;
      if (business?.owner_id) {
        const { error: legacyError } = await admin.from("business_members").update({ is_active: active })
          .eq("owner_id", business.owner_id).eq("user_id", userId);
        if (legacyError) {
          await admin.from("company_memberships").update({ is_active: member.is_active })
            .eq("business_id", businessId).eq("user_id", userId);
          throw new Error("Legacy membership update failed: " + legacyError.message);
        }
      }
      return Response.json({ updated: true, is_active: active, business_id: businessId }, { headers });
    }

    return jsonError("Unsupported action", 400, headers);
  } catch (error) {
    console.error("manage-employees:", error);
    return jsonError(error instanceof Error ? error.message : "Request failed", 400, headers);
  }
});
