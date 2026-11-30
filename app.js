(() => {
  const $ = (id) => document.getElementById(id);
  const config = window.OM_TRADERS_CONFIG || {};
  const hasConfig = config.supabaseUrl && config.supabaseAnonKey &&
    !config.supabaseAnonKey.includes("PASTE_YOUR");
  let client = null;
  let currentUser = null;

  const money = (value) => new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", maximumFractionDigits: 2
  }).format(Number(value || 0));

  function showLogin(message = "") {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    $("loginMessage").textContent = message;
  }

  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("userEmail").textContent = currentUser?.email || "";
  }

  async function loadDashboard() {
    const [business, sales, purchases, customers, products] = await Promise.all([
      client.from("businesses").select("business_name,address,phone,gstin").eq("owner_id", currentUser.id).maybeSingle(),
      client.from("invoices").select("total_amount").eq("owner_id", currentUser.id).eq("invoice_type", "sale").eq("status", "posted"),
      client.from("invoices").select("total_amount").eq("owner_id", currentUser.id).eq("invoice_type", "purchase").eq("status", "posted"),
      client.from("parties").select("id", { count: "exact", head: true }).eq("owner_id", currentUser.id).in("party_type", ["customer", "both"]),
      client.from("products").select("id", { count: "exact", head: true }).eq("owner_id", currentUser.id)
    ]);

    for (const result of [business, sales, purchases, customers, products]) {
      if (result.error) throw result.error;
    }

    const profile = business.data;
    $("businessTitle").textContent = profile?.business_name || "OM TRADERS";
    $("businessName").value = profile?.business_name || "OM TRADERS";
    $("businessPhone").value = profile?.phone || "";
    $("businessGstin").value = profile?.gstin || "";
    $("businessAddress").value = profile?.address || "";
    $("setupNotice").classList.toggle("hidden", Boolean(profile));
    $("salesTotal").textContent = money((sales.data || []).reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    $("purchaseTotal").textContent = money((purchases.data || []).reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    $("customerCount").textContent = customers.count || 0;
    $("productCount").textContent = products.count || 0;

    const { data: member, error: memberError } = await client
      .from("business_members").select("role").eq("owner_id", currentUser.id)
      .eq("user_id", currentUser.id).maybeSingle();
    if (!memberError && member?.role) $("roleTag").textContent = member.role === "admin" ? "Admin" : "Employee";
  }

  async function start() {
    if (!hasConfig) {
      showLogin("Supabase publishable/anon key अभी config.js में जोड़नी बाकी है।");
      return;
    }
    if (!window.supabase?.createClient) {
      showLogin("Supabase library load नहीं हुई। Internet connection जाँचें और refresh करें।");
      return;
    }
    client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    const { data, error } = await client.auth.getSession();
    if (error) return showLogin(error.message);
    if (data.session?.user) {
      currentUser = data.session.user;
      showApp();
      try { await loadDashboard(); }
      catch (e) { $("businessMessage").textContent = e.message || "Dashboard load नहीं हो पाया।"; }
    } else {
      showLogin();
    }
    client.auth.onAuthStateChange((_event, session) => {
      currentUser = session?.user || null;
      if (!currentUser) showLogin();
      else {
        showApp();
        setTimeout(() => loadDashboard().catch(e => {
          $("businessMessage").textContent = e.message || "Dashboard load नहीं हो पाया।";
        }), 0);
      }
    });
  }

  $("loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!hasConfig) return showLogin("पहले config.js में Supabase publishable/anon key जोड़ें।");
    $("loginMessage").textContent = "Login हो रहा है…";
    const { error } = await client.auth.signInWithPassword({
      email: $("email").value.trim(), password: $("password").value
    });
    if (error) $("loginMessage").textContent = error.message;
  });

  $("logoutButton").addEventListener("click", async () => {
    if (client) await client.auth.signOut();
  });

  $("businessForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("businessMessage").textContent = "Saving…";
    const payload = {
      owner_id: currentUser.id,
      business_name: $("businessName").value.trim(),
      phone: $("businessPhone").value.trim() || null,
      gstin: $("businessGstin").value.trim().toUpperCase() || null,
      address: $("businessAddress").value.trim() || null
    };
    const { error } = await client.from("businesses").upsert(payload, { onConflict: "owner_id" });
    if (error) {
      $("businessMessage").textContent = error.message;
      return;
    }
    $("businessMessage").textContent = "Business profile saved.";
    await loadDashboard();
  });

  start();
})();