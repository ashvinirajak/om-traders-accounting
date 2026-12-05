import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedOrigins = new Set(["https://ashvinirajak.github.io", "http://localhost:3000", "http://127.0.0.1:5500"]);
const permissionKeys = ["sales", "purchase", "stock", "parties", "vouchers", "reports"];
const corsHeaders = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins.has(origin) ? origin : "https://ashvinirajak.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  const headers = corsHeaders(origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405, headers });
  try {
    if (origin && !allowedOrigins.has(origin)) return Response.json({ error: "Origin not allowed" }, { status: 403, headers });
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return Response.json({ error: "Login required" }, { status: 401, headers });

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
    if (authError || !authData.user) return Response.json({ error: "Invalid session" }, { status: 401, headers });
    const ownerId = authData.user.id;
    const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const body = await req.json();
    const action = String(body?.action || "");
    const businessId = String(body?.business_id || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(businessId))
      return Response.json({ error: "Valid Company चुनें।" }, { status: 400, headers });

    const { data: business, error: businessError } = await admin.from("businesses")
      .select("id,owner_id").eq("id", businessId).eq("owner_id", ownerId).maybeSingle();
    if (businessError) throw businessError;
    if (!business) return Response.json({ error: "यह Company आपके Owner Login से जुड़ी नहीं है।" }, { status: 403, headers });

    if (action === "list") {
      const { data, error } = await admin.from("business_members")
        .select("user_id,email,role,permissions,is_active").eq("owner_id", ownerId)
        .eq("business_id", businessId).order("email", { ascending: true });
      if (error) throw error;
      return Response.json({ employees: data || [] }, { headers });
    }
    if (action === "invite") {
      const email = String(body?.email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
        return Response.json({ error: "Valid employee email दर्ज करें।" }, { status: 400, headers });
      const supplied = body?.permissions && typeof body.permissions === "object" ? body.permissions : {};
      const permissions = Object.fromEntries(permissionKeys.map(key => [key, supplied[key] === true]));
      const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
        redirectTo: siteUrl, data: { invited_by_business_owner: ownerId },
      });
      if (inviteError) throw inviteError;
      const { error: memberError } = await admin.from("business_members").insert({
        owner_id: ownerId, business_id: businessId, user_id: invited.user.id,
        email, role: "employee", permissions, is_active: true,
      });
      if (memberError) throw new Error("Invite email भेजा गया, लेकिन membership save नहीं हुई: " + memberError.message);
      return Response.json({ invited: true }, { headers });
    }
    if (action === "activate" || action === "deactivate") {
      const userId = String(body?.user_id || "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId) || userId === ownerId)
        return Response.json({ error: "Invalid employee" }, { status: 400, headers });
      const { data: member, error: lookupError } = await admin.from("business_members")
        .select("user_id").eq("owner_id", ownerId).eq("business_id", businessId)
        .eq("user_id", userId).maybeSingle();
      if (lookupError) throw lookupError;
      if (!member) return Response.json({ error: "Employee नहीं मिला।" }, { status: 404, headers });
      const { error } = await admin.from("business_members").update({ is_active: action === "activate" })
        .eq("owner_id", ownerId).eq("business_id", businessId).eq("user_id", userId);
      if (error) throw error;
      return Response.json({ updated: true, is_active: action === "activate" }, { headers });
    }
    return Response.json({ error: "Unsupported action" }, { status: 400, headers });
  } catch (error) {
    console.error("manage-employees:", error);
    return Response.json({ error: error instanceof Error ? error.message : "Request failed" }, { status: 400, headers });
  }
});
