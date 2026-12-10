(() => {
  const $ = (id) => document.getElementById(id);
  const config = window.OM_TRADERS_CONFIG || {};
  const hasConfig = config.supabaseUrl && config.supabaseAnonKey &&
    !config.supabaseAnonKey.includes("PASTE_YOUR");
  // Capture the callback type before Supabase processes and may clean the URL fragment.
  const initialAuthCallback = (() => {
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    const queryParams = new URLSearchParams(location.search);
    return ["invite", "recovery"].includes(hashParams.get("type")) ||
      ["invite", "recovery"].includes(queryParams.get("type")) || queryParams.has("code");
  })();
  let client = null;
  let currentUser = null;
  let businessOwnerId = null;
  let currentRole = null;
  let currentPermissions = {};
  let passwordSetupCompleted = false;
  let partiesCache = [];
  let productsCache = [];
  let accountingAccountsCache = [];
  let editingInvoiceId = null;
  let editingPostedInvoiceId = null;
  let editingPartyId = null;
  let editingProductId = null;
  let editingTransactionId = null;
  let editingAccountingVoucherId = null;

  // UI checks are convenience only; Supabase RLS/RPC remains the security boundary.
  const hasPermission = (key) => currentRole === "admin" || currentPermissions[key] === true;

  const money = (value) => new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", maximumFractionDigits: 2
  }).format(Number(value || 0));
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const setMessage = (id, message, error = false) => {
    $(id).textContent = message;
    $(id).classList.toggle("error", error);
  };

  function startupErrorMessage(error) {
    const message = String(error?.message || error || "डेटा लोड नहीं हुआ।");
    if (error?.code === "42501" || /row-level security|permission denied|not allowed/i.test(message)) {
      return "Employee access policy लागू नहीं है। Supabase SQL Editor में ये migrations क्रम से चलाएँ: 20261201_business_member_permissions.sql, 20261201_employee_invoice_rpc_access.sql और 20261202_business_members_self_read.sql. फिर Logout करके दोबारा Login करें। मूल त्रुटि: " + message;
    }
    return message;
  }

  function isPasswordSetupLink() {
    return !passwordSetupCompleted && initialAuthCallback;
  }
  function showPasswordSetup() {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    $("createAccountView").classList.add("hidden");
    $("passwordSetupView").classList.remove("hidden");
    $("loginForm").classList.add("hidden");
    $("showCreateAccount").classList.add("hidden");
    $("loginMessage").textContent = "";
  }
  function showLogin(message = "") {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    $("createAccountView").classList.add("hidden");
    $("passwordSetupView").classList.add("hidden");
    $("loginForm").classList.remove("hidden");
    $("showCreateAccount").classList.remove("hidden");
    $("loginMessage").textContent = message;
  }
  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("userEmail").textContent = currentUser?.email || "";
    const requestedPage = location.hash.slice(1);
    const initialPage = requestedPage === "dashboardStats" ? "dashboardPage" : requestedPage;
    showPage($(initialPage) ? initialPage : "gateway", !$(initialPage));
  }

  // Resolve the signed-in user's business. All accounting rows belong to owner_id,
  // not necessarily to the employee's auth user ID.
  async function loadBusinessContext() {
    const { data: member, error } = await client.from("business_members")
      .select("owner_id,role,permissions,is_active")
      .eq("user_id", currentUser.id)
      .maybeSingle();
    if (error) throw error;
    // The owner can work directly under auth.uid(); linked employees need a
    // business_members row. Preserve the original Admin login in both cases.
    if (member && member.is_active === false) {
      await client.auth.signOut();
      throw new Error("आपका Employee Login बंद किया गया है। Business Owner से संपर्क करें।");
    }
    if (!member || (member.owner_id === currentUser.id && member.role === "admin")) {
      // Some existing projects keep an explicit owner/admin membership row.
      // Treat that row the same as a direct owner login.
      businessOwnerId = currentUser.id;
      currentRole = "admin";
      currentPermissions = {};
    } else {
      if (!member.owner_id || member.owner_id === currentUser.id) throw new Error("Business membership mapping सही नहीं है।");
      businessOwnerId = member.owner_id;
      currentRole = member.role || "employee";
      currentPermissions = member.permissions || {};
    }
    $("roleTag").textContent = currentRole === "admin" ? "Admin" : "Employee";
    applyRolePermissions();
  }

  // UI visibility is convenience only; Supabase RLS remains the security boundary.
  function applyRolePermissions() {
    const isAdmin = currentRole === "admin";
    const can = (key) => isAdmin || currentPermissions[key] === true;

    const canReadParties = can("parties") || can("sales") || can("purchase");
    const canReadProducts = can("stock") || can("sales") || can("purchase");
    const canVoucher = can("sales") || can("purchase");
    const canViewOperationalReports = can("reports") && canVoucher;
    $("businessForm").hidden = !isAdmin;
    if ($("employeeManagement")) $("employeeManagement").hidden = !(isAdmin && currentUser?.id === businessOwnerId);
    if ($("payroll")) $("payroll").hidden = !(isAdmin && currentUser?.id === businessOwnerId);
    document.querySelectorAll('[href="#payroll"]').forEach(link => { link.hidden = !(isAdmin && currentUser?.id === businessOwnerId); });
    $("partyForm").hidden = !can("parties");
    $("productForm").hidden = !can("stock");
    if ($("stockAdjustmentPanel")) $("stockAdjustmentPanel").hidden = !can("stock");
    $("partyRows").closest("article").hidden = !canReadParties;
    $("productRows").closest("article").hidden = !canReadProducts;
    const pageAccess = {
      gateway: true, dashboardPage: true,
      employeeManagement: currentRole === "admin" && currentUser?.id === businessOwnerId,
      payroll: currentRole === "admin" && currentUser?.id === businessOwnerId,
      masters: canReadParties || canReadProducts,
      billing: canVoucher,
      accounts: canVoucher,
      voucherBook: hasPermission("vouchers"),
      ledger: can("reports") && canReadParties,
      daybook: canViewOperationalReports,
      reports: canViewOperationalReports,
      accountingReports: can("reports"), gstReturns: can("reports"), backups: isAdmin
    };
    Object.entries(pageAccess).forEach(([id, allowed]) => {
      if ($(id)) $(id).hidden = !allowed;
    });
    document.querySelectorAll(".tally-menu a[href^='#'], .gateway-panel a[href^='#']").forEach(link => {
      const id = link.getAttribute("href").slice(1);
      if (Object.prototype.hasOwnProperty.call(pageAccess, id)) link.hidden = !pageAccess[id];
    });

    const invoiceType = $("invoiceType");
    const saleOption = [...invoiceType.options].find(option => option.value === "sale");
    const purchaseOption = [...invoiceType.options].find(option => option.value === "purchase");
    if (saleOption) saleOption.disabled = !can("sales");
    if (purchaseOption) purchaseOption.disabled = !can("purchase");
    $("invoiceForm").hidden = !can("sales") && !can("purchase");
    if (invoiceType.selectedOptions[0]?.disabled) {
      invoiceType.value = can("sales") ? "sale" : "purchase";
      invoiceType.dispatchEvent(new Event("change"));
    }

    const transactionType = $("transactionType");
    const receiptOption = [...transactionType.options].find(option => option.value === "receipt");
    const paymentOption = [...transactionType.options].find(option => option.value === "payment");
    if (receiptOption) receiptOption.disabled = !can("sales");
    if (paymentOption) paymentOption.disabled = !can("purchase");
    $("transactionForm").hidden = !can("sales") && !can("purchase");
    if (transactionType.selectedOptions[0]?.disabled) {
      transactionType.value = can("sales") ? "receipt" : "payment";
      transactionType.dispatchEvent(new Event("change"));
    }
  }

  async function loadDashboard() {
    const canReadParties = hasPermission("parties") || hasPermission("sales") || hasPermission("purchase");
    const canReadProducts = hasPermission("stock") || hasPermission("sales") || hasPermission("purchase");
    const [business, sales, purchases, customers, products] = await Promise.all([
      client.from("businesses").select("business_name,address,phone,gstin").eq("owner_id", businessOwnerId).maybeSingle(),
      hasPermission("sales") ? fetchAllRows(() => client.from("invoices").select("total_amount,invoice_date").eq("owner_id", businessOwnerId).eq("invoice_type", "sale").eq("status", "posted").order("invoice_date")).then(data=>({data,error:null})) : Promise.resolve({data:[],error:null}),
      hasPermission("purchase") ? fetchAllRows(() => client.from("invoices").select("total_amount,invoice_date").eq("owner_id", businessOwnerId).eq("invoice_type", "purchase").eq("status", "posted").order("invoice_date")).then(data=>({data,error:null})) : Promise.resolve({data:[],error:null}),
      canReadParties ? client.from("parties").select("id", { count: "exact", head: true }).eq("owner_id", businessOwnerId).in("party_type", ["customer", "both"]) : Promise.resolve({data:[],count:0,error:null}),
      canReadProducts ? client.from("products").select("id", { count: "exact", head: true }).eq("owner_id", businessOwnerId) : Promise.resolve({data:[],count:0,error:null})
    ]);
    for (const result of [business, sales, purchases, customers, products]) if (result.error) throw result.error;
    const profile = business.data;
    const signupProfile = currentUser?.user_metadata || {};
    $("businessTitle").textContent = profile?.business_name || signupProfile.business_name || "OM TRADERS";
    $("gatewayCompanyLabel").textContent = profile?.business_name || signupProfile.business_name || "OM TRADERS";
    $("businessName").value = profile?.business_name || signupProfile.business_name || "OM TRADERS";
    $("businessPhone").value = profile?.phone || signupProfile.phone || "";
    $("businessGstin").value = profile?.gstin || "";
    $("businessAddress").value = profile?.address || "";
    $("setupNotice").classList.toggle("hidden", Boolean(profile));
    $("salesTotal").textContent = money((sales.data || []).reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    $("purchaseTotal").textContent = money((purchases.data || []).reduce((sum, row) => sum + Number(row.total_amount || 0), 0));
    $("customerCount").textContent = customers.count || 0;
    $("productCount").textContent = products.count || 0;
    $("roleTag").textContent = currentRole === "admin" ? "Admin" : "Employee";
    renderDashboardAnalytics(sales.data || [], purchases.data || []);
  }

  function renderDashboardAnalytics(salesRows, purchaseRows) {
    const period = Math.max(1, Number($("dashboardPeriod")?.value || 6));
    const now = new Date();
    const buckets = [];
    for (let offset = period - 1; offset >= 0; offset--) {
      const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      buckets.push({ key: date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0"),
        label: date.toLocaleDateString("en-US", { month: "short" }), sales: 0, purchases: 0 });
    }
    const bucketMap = new Map(buckets.map(bucket => [bucket.key, bucket]));
    const addRows = (rows, key) => rows.forEach(row => {
      if (!row.invoice_date) return;
      const date = new Date(row.invoice_date + "T00:00:00");
      if (Number.isNaN(date.getTime())) return;
      const bucket = bucketMap.get(date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0"));
      if (bucket) bucket[key] += Number(row.total_amount || 0);
    });
    addRows(salesRows, "sales");
    addRows(purchaseRows, "purchases");
    const selectedSales = salesRows.filter(row => row.invoice_date && bucketMap.has(String(row.invoice_date).slice(0, 7)));
    const selectedPurchases = purchaseRows.filter(row => row.invoice_date && bucketMap.has(String(row.invoice_date).slice(0, 7)));
    const sum = rows => rows.reduce((total, row) => total + Number(row.total_amount || 0), 0);
    $("chartSalesTotal").textContent = money(sum(selectedSales));
    $("chartPurchaseTotal").textContent = money(sum(selectedPurchases));
    $("chartSalesCount").textContent = String(selectedSales.length);
    $("chartPurchaseCount").textContent = String(selectedPurchases.length);
    const maxValue = Math.max(1, ...buckets.flatMap(bucket => [bucket.sales, bucket.purchases]));
    $("dashboardTrendChart").innerHTML = buckets.map(bucket => {
      const salesHeight = Math.max(2, bucket.sales / maxValue * 100);
      const purchaseHeight = Math.max(2, bucket.purchases / maxValue * 100);
      return '<div class="trend-month"><div class="trend-bars"><span class="trend-bar trend-bar-sales" style="height:' + salesHeight.toFixed(2) + '%" title="Sales ' + escapeHtml(money(bucket.sales)) + '"></span><span class="trend-bar trend-bar-purchase" style="height:' + purchaseHeight.toFixed(2) + '%" title="Purchase ' + escapeHtml(money(bucket.purchases)) + '"></span></div><span class="trend-month-label">' + escapeHtml(bucket.label) + '</span></div>';
    }).join("");
    $("dashboardTrendChart").style.gridTemplateColumns = "repeat(" + buckets.length + ", minmax(0, 1fr))";
  }

  $("dashboardPeriod")?.addEventListener("change", () => {
    // Re-load only the dashboard's verified posted invoice data for the selected period.
    loadDashboard().catch(error => showAppStatus("Dashboard refresh failed: " + formatError(error), true));
  });

  async function fetchAllRows(buildQuery, pageSize = 500) {
    const rows = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await buildQuery().range(offset, offset + pageSize - 1);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < pageSize) return rows;
    }
  }
  async function loadParties() {
    const data = await fetchAllRows(() => client.from("parties")
      .select("id,name,party_type,phone,gstin,address,opening_balance").eq("owner_id", businessOwnerId)
      .order("name", { ascending: true }));
    partiesCache = data || [];
    renderParties();
    const selectedLedger = $("ledgerParty").value;
    $("ledgerParty").innerHTML = '<option value="">Party चुनें</option>' + partiesCache.map(p => '<option value="' + p.id + '">' + escapeHtml(p.name) + '</option>').join("");
    if (partiesCache.some(p => p.id === selectedLedger)) $("ledgerParty").value = selectedLedger;
    $("transactionType").dispatchEvent(new Event("change"));
  }
  function renderParties() {
    const q = $("partySearch").value.trim().toLowerCase();
    const rows = partiesCache.filter(p => [p.name,p.phone,p.party_type].some(v => String(v || "").toLowerCase().includes(q)));
    $("partyRows").innerHTML = rows.length ? rows.map(p => `<tr>
      <td><strong>${escapeHtml(p.name)}</strong></td><td>${escapeHtml(p.party_type)}</td>
      <td>${escapeHtml(p.phone || "—")}</td><td>${money(p.opening_balance)}</td>
      <td>${hasPermission("parties") ? `<button class="table-action" data-edit-party="${p.id}">Edit</button> <button class="table-action danger" data-delete-party="${p.id}" aria-label="Delete party">Delete</button>` : "—"}</td></tr>`).join("")
      : '<tr><td colspan="5">कोई Party नहीं मिली।</td></tr>';
    $("partyListMessage").textContent = `${partiesCache.length} parties saved`;
  }
  async function loadProducts() {
    let productRows;
    try {
      productRows = await fetchAllRows(() => client.from("products")
        .select("id,name,sku,unit,purchase_rate,sale_rate,opening_stock,current_stock,gst_percent,reorder_level,hsn_code")
        .eq("owner_id", businessOwnerId).order("name", { ascending: true }));
    } catch (error) {
      if (!/current_stock|reorder_level|hsn_code/.test(String(error?.message || ""))) throw error;
      productRows = await fetchAllRows(() => client.from("products")
        .select("id,name,sku,unit,purchase_rate,sale_rate,opening_stock,current_stock,gst_percent")
        .eq("owner_id", businessOwnerId).order("name", { ascending: true }));
    }
    productsCache = productRows || [];
    renderProducts();
    await loadStockRegisterMovementTotals();
    const historyProduct = $("stockHistoryProduct");
    if (historyProduct) {
      const selected = historyProduct.value;
      historyProduct.innerHTML = '<option value="">सभी Products</option>' + productsCache.map(p => '<option value="' + p.id + '">' + escapeHtml(p.name) + '</option>').join("");
      if (productsCache.some(p => p.id === selected)) historyProduct.value = selected;
    }
    const adjustmentProduct = $("stockAdjustmentProduct");
    if (adjustmentProduct) {
      const selectedAdjustment = adjustmentProduct.value;
      adjustmentProduct.innerHTML = '<option value="">Product चुनें</option>' + productsCache.map(p => '<option value="' + p.id + '">' + escapeHtml(p.name) + '</option>').join("");
      if (productsCache.some(p => p.id === selectedAdjustment)) adjustmentProduct.value = selectedAdjustment;
    }
    document.querySelectorAll(".line-product").forEach(select => { const current=select.value; select.innerHTML='<option value="">Product चुनें</option>'+productsCache.map(p=>'<option value="'+p.id+'">'+escapeHtml(p.name)+'</option>').join(""); select.value=current; });
    if ($("stockHistoryRows")) await loadStockMovementHistory();
  }
  function renderProducts() {
    const q = $("productSearch").value.trim().toLowerCase();
    const rows = productsCache.filter(p => [p.name,p.sku,p.unit].some(v => String(v || "").toLowerCase().includes(q)));
    $("productRows").innerHTML = rows.length ? rows.map(p => {
      const stock = Number(p.current_stock ?? p.opening_stock ?? 0);
      const threshold = Number(p.reorder_level ?? 5);
      const low = stock <= threshold;
      return `<tr>
      <td><strong>${escapeHtml(p.name)}</strong><small class="cell-sub">${Number(p.gst_percent || 0)}% GST</small></td>
      <td>${escapeHtml(p.sku || "—")}</td><td>${money(p.sale_rate)}</td>
      <td>${stock.toLocaleString("en-IN")} ${escapeHtml(p.unit || "")} ${low ? '<small class="stock-status low">Low stock</small>' : '<small class="stock-status healthy">In stock</small>'}</td>
      <td>${hasPermission("stock") ? `<button class="table-action" data-edit-product="${p.id}">Edit</button> <button class="table-action danger" data-delete-product="${p.id}" aria-label="Delete product">Delete</button>` : "—"}</td></tr>`;
    }).join("")
      : '<tr><td colspan="5">कोई Product नहीं मिला।</td></tr>';
    renderStockSummary();
    renderStockRegister();
  }
  function renderStockRegister() {
    const body = $("stockRegisterRows");
    if (!body) return;
    const term = String($("stockRegisterSearch")?.value || "").trim().toLowerCase();
    const rows = productsCache.filter(p => [p.name,p.sku,p.unit].some(v => String(v || "").toLowerCase().includes(term)));
    body.innerHTML = rows.length ? rows.map((p,index) => {
      const opening=Number(p.opening_stock||0), movement=stockRegisterMovementTotals[p.id]||{purchase:0,sale:0};
      const closing=Number(p.current_stock??opening), rate=Number(p.purchase_rate||0), value=Math.max(0,closing)*rate;
      const threshold=Number(p.reorder_level??5), status=closing<=0?"Out of stock":closing<=threshold?"Reorder":"In stock";
      const statusClass=closing<=0?"empty":closing<=threshold?"low":"healthy";
      return '<tr><td>'+(index+1)+'</td><td><strong>'+escapeHtml(p.name)+'</strong><small class="cell-sub">'+escapeHtml(p.unit||"")+'</small></td><td>'+escapeHtml(p.sku||"—")+'</td><td>'+opening.toLocaleString("en-IN")+'</td><td class="stock-quantity in">+'+movement.purchase.toLocaleString("en-IN")+'</td><td class="stock-quantity out">−'+movement.sale.toLocaleString("en-IN")+'</td><td><strong>'+closing.toLocaleString("en-IN")+'</strong></td><td>'+money(rate)+'</td><td><strong>'+money(value)+'</strong></td><td><span class="stock-status '+statusClass+'">'+status+'</span></td><td>'+(hasPermission("stock")?'<button class="table-action" data-edit-product="'+p.id+'">Edit</button>':"—")+'</td></tr>';
    }).join(""):'<tr><td colspan="11">कोई Product नहीं मिला।</td></tr>';
    const lowItems=productsCache.filter(p=>Number(p.current_stock??p.opening_stock??0)<=Number(p.reorder_level??5)).sort((a,b)=>Number(a.current_stock??a.opening_stock??0)-Number(b.current_stock??b.opening_stock??0));
    $("stockRegisterItemCount").textContent=productsCache.length.toLocaleString("en-IN");
    const totalClosingQty=productsCache.reduce((sum,p)=>sum+Number(p.current_stock??p.opening_stock??0),0);
    $("stockRegisterClosingQty").textContent=totalClosingQty.toLocaleString("en-IN");
    $("stockRegisterValue").textContent=$("stockValue").textContent;
    $("stockRegisterLowCount").textContent=lowItems.length.toLocaleString("en-IN");
    $("stockRegisterOutCount").textContent=productsCache.filter(p=>Number(p.current_stock??p.opening_stock??0)<=0).length.toLocaleString("en-IN");
    $("stockRegisterLowRows").innerHTML=lowItems.length?lowItems.map(p=>'<tr><td>'+escapeHtml(p.name)+'</td><td>'+Number(p.current_stock??p.opening_stock??0).toLocaleString("en-IN")+' '+escapeHtml(p.unit||"")+'</td><td>'+Number(p.reorder_level??5).toLocaleString("en-IN")+' '+escapeHtml(p.unit||"")+'</td><td><span class="stock-status '+(Number(p.current_stock??p.opening_stock??0)<=0?"empty":"low")+'">'+(Number(p.current_stock??p.opening_stock??0)<=0?"Out of stock":"Reorder")+'</span></td></tr>').join(""):'<tr><td colspan="4">कोई Low Stock item नहीं है।</td></tr>';
  }
  let stockRegisterMovementTotals = {};
  async function loadStockRegisterMovementTotals() {
    if(!client||!businessOwnerId||(!hasPermission("stock")&&!hasPermission("sales")&&!hasPermission("purchase")))return;
    try {
      const rows=await fetchAllRows(()=>client.from("stock_movements").select("product_id,movement_type,quantity").eq("owner_id",businessOwnerId));
      stockRegisterMovementTotals={};
      (rows||[]).forEach(row=>{
        const item=stockRegisterMovementTotals[row.product_id]||={purchase:0,sale:0};
        const quantity=Number(row.quantity||0);
        if(row.movement_type==="purchase")item.purchase+=quantity;
        else if(row.movement_type==="sale")item.sale+=quantity;
      });
      renderStockRegister();
      $("stockRegisterMessage").textContent="Purchase In और Sales Out केवल posted stock movements से हैं। Manual adjustments Closing Qty में शामिल हैं।";
    } catch(error){$("stockRegisterMessage").textContent="Movement totals उपलब्ध नहीं: "+(error?.message||error);}
  }
  function renderStockSummary() {
    const total = productsCache.length;
    const lowItems = productsCache.filter(p => Number(p.current_stock ?? p.opening_stock ?? 0) <= Number(p.reorder_level ?? 5));
    const outItems = productsCache.filter(p => Number(p.current_stock ?? p.opening_stock ?? 0) <= 0);
    const stockValue = productsCache.reduce((sum, p) => sum + Math.max(0, Number(p.current_stock ?? p.opening_stock ?? 0)) * Number(p.purchase_rate || 0), 0);
    $("stockTotalItems").textContent = total.toLocaleString("en-IN");
    $("stockLowCount").textContent = lowItems.length.toLocaleString("en-IN");
    $("stockOutCount").textContent = outItems.length.toLocaleString("en-IN");
    $("stockValue").textContent = money(stockValue);
    $("lowStockRows").innerHTML = lowItems.length ? lowItems
      .sort((a,b) => Number(a.current_stock ?? a.opening_stock ?? 0) - Number(b.current_stock ?? b.opening_stock ?? 0))
      .map(p => `<tr><td><strong>${escapeHtml(p.name)}</strong><small class="cell-sub">${escapeHtml(p.sku || "No code")}</small></td>
        <td>${Number(p.current_stock ?? p.opening_stock ?? 0).toLocaleString("en-IN")} ${escapeHtml(p.unit || "")}</td>
        <td>${Number(p.reorder_level ?? 5).toLocaleString("en-IN")} ${escapeHtml(p.unit || "")}</td>
        <td><span class="stock-status ${Number(p.current_stock ?? p.opening_stock ?? 0) <= 0 ? "empty" : "low"}">${Number(p.current_stock ?? p.opening_stock ?? 0) <= 0 ? "Out of stock" : "Reorder"}</span></td></tr>`).join("")
      : '<tr><td colspan="4">अभी कोई Low Stock item नहीं है।</td></tr>';
  }
  async function loadStockMovementHistory() {
    const body = $("stockHistoryRows");
    if (!body || !client || !businessOwnerId) return;
    if (!hasPermission("stock") && !hasPermission("sales") && !hasPermission("purchase")) {
      body.innerHTML = '<tr><td colspan="7">आपको Stock History देखने की अनुमति नहीं है।</td></tr>';
      return;
    }
    body.innerHTML = '<tr><td colspan="7">History लोड हो रही है…</td></tr>';
    const productId = $("stockHistoryProduct").value;
    const fromDate = $("stockHistoryFrom").value;
    const toDate = $("stockHistoryTo").value;
    let rows;
    try {
      const [invoiceRows, adjustmentRows] = await Promise.all([
        fetchAllRows(() => {
          let query = client.from("stock_movements").select("id,product_id,movement_type,quantity,created_at,products(name,unit),invoices(invoice_no,invoice_date,invoice_type,parties(name))").eq("owner_id", businessOwnerId).order("created_at", { ascending: false });
          if (productId) query = query.eq("product_id", productId);
          if (fromDate) query = query.gte("created_at", new Date(fromDate + "T00:00:00").toISOString());
          if (toDate) { const nextDay = new Date(toDate + "T00:00:00"); nextDay.setDate(nextDay.getDate()+1); query = query.lt("created_at", nextDay.toISOString()); }
          return query;
        }),
        hasPermission("stock") ? fetchAllRows(() => {
          let query = client.from("stock_adjustments").select("id,product_id,adjustment_type,quantity,reason,adjustment_date,created_at,products(name,unit)").eq("owner_id", businessOwnerId).order("created_at", { ascending: false });
          if (productId) query = query.eq("product_id", productId);
          if (fromDate) query = query.gte("adjustment_date", fromDate);
          if (toDate) query = query.lte("adjustment_date", toDate);
          return query;
        }) : Promise.resolve([])
      ]);
      rows = [...invoiceRows, ...adjustmentRows.map(row => ({
        ...row,
        movement_type: row.adjustment_type === "increase" ? "adjustment_in" : "adjustment_out",
        created_at: row.adjustment_date ? new Date(row.adjustment_date + "T12:00:00").toISOString() : row.created_at,
        adjustment_reason: row.reason,
        invoices: { invoice_no: "Stock Adjustment", invoice_date: row.adjustment_date, parties: { name: "Manual adjustment" } }
      }))].sort((a,b) => new Date(b.created_at || 0)-new Date(a.created_at || 0)).slice(0,250);
    } catch (error) {
      body.innerHTML = '<tr><td colspan="7">Stock History लोड नहीं हुई: ' + escapeHtml(error.message) + '</td></tr>';
      return;
    }
    body.innerHTML = rows.length ? rows.map(row => {
      const purchase = row.movement_type === "purchase", adjustmentIn = row.movement_type === "adjustment_in", adjustmentOut = row.movement_type === "adjustment_out";
      const adjustment = adjustmentIn || adjustmentOut, increase = purchase || adjustmentIn;
      const invoice = row.invoices || {}, party = invoice.parties || {};
      const date = row.created_at ? new Date(row.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—";
      const kind = adjustment ? (increase ? "Adjustment +" : "Adjustment −") : (purchase ? "Purchase" : "Sales");
      const detail = adjustment ? row.adjustment_reason : ("Bill date: " + (invoice.invoice_date || "—"));
      return '<tr><td>' + escapeHtml(date) + '</td><td>' + escapeHtml(row.products?.name || "—") + '</td>' +
        '<td><span class="stock-status ' + (increase ? "healthy" : "low") + '">' + kind + '</span></td>' +
        '<td>' + escapeHtml(invoice.invoice_no || "—") + '<small class="cell-sub">' + escapeHtml(detail || "") + '</small></td>' +
        '<td>' + escapeHtml(party.name || "—") + '</td><td class="stock-quantity ' + (increase ? "in" : "out") + '">' + (increase ? "+" : "−") + Number(row.quantity || 0).toLocaleString("en-IN") + ' ' + escapeHtml(row.products?.unit || "") + '</td>' +
        '<td>' + (increase ? "Stock बढ़ा" : "Stock घटा") + '</td></tr>';
    }).join("") : '<tr><td colspan="7">चुनी गई अवधि में कोई Stock Movement नहीं मिला।</td></tr>';
    $("stockHistoryMessage").textContent = rows.length + " movements दिखाए गए (अधिकतम 250)।";
  }

  async function loadInvoiceOptions(selectedId = "") {
    const party = $("invoiceParty");
    const type = $("invoiceType").value;
    const eligible = partiesCache.filter(p => type === "sale" ? ["customer","both"].includes(p.party_type) : ["supplier","both"].includes(p.party_type));
    party.innerHTML = '<option value="">Party चुनें</option>' + eligible.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("");
    if (selectedId && eligible.some(p => p.id === selectedId)) party.value = selectedId;
    $("quickAddPartyPanel").hidden = true;
    $("quickPartyMessage").textContent = "";
  }
  async function saveQuickInvoiceParty() {
    if (!currentUser) return;
    if (!hasPermission("parties")) return setMessage("quickPartyMessage", "आपको नई Party जोड़ने की अनुमति नहीं है। Admin से Parties permission लें।", true);
    const name = $("quickPartyName").value.trim();
    if (!name) return setMessage("quickPartyMessage", "Party का नाम भरें।", true);
    const type = $("invoiceType").value === "sale" ? "customer" : "supplier";
    setMessage("quickPartyMessage", "Party सेव हो रही है…");
    const payload = { owner_id: businessOwnerId, name, party_type: type,
      phone: $("quickPartyPhone").value.trim() || null,
      gstin: $("quickPartyGstin").value.trim().toUpperCase() || null,
      address: $("quickPartyAddress").value.trim() || null, opening_balance: 0 };
    const { data, error } = await client.from("parties").insert(payload).select("id").single();
    if (error) return setMessage("quickPartyMessage", "Party सेव नहीं हुई: " + error.message, true);
    await refreshMasters();
    await loadInvoiceOptions(data.id);
    $("quickPartyName").value = "";
    $("quickPartyPhone").value = "";
    $("quickPartyGstin").value = "";
    $("quickPartyAddress").value = "";
    setMessage("invoiceMessage", "नया " + (type === "customer" ? "Customer" : "Supplier") + " सेव होकर Invoice में चुन लिया गया।");
  }
  async function editPostedInvoice(id) {
    const message = $("invoiceMessage");
    setMessage("invoiceMessage", "Posted Bill खोला जा रहा है…");
    $("invoiceForm").scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const requiredFields = ["invoiceForm", "invoiceType", "invoiceNumber", "invoiceDate", "invoiceDiscount", "invoiceParty", "invoiceLines", "invoiceSubmitButton", "invoiceEditCancel", "invoiceSubtotal", "invoiceTax", "invoiceGrandTotal"];
      const missingFields = requiredFields.filter(fieldId => !$(fieldId));
      if (missingFields.length) throw new Error("Invoice स्क्रीन के कुछ फ़ील्ड लोड नहीं हुए (" + missingFields.join(", ") + ")। पेज Refresh करके फिर कोशिश करें।");
      if (!client || !businessOwnerId) throw new Error("Login session या Business उपलब्ध नहीं है। Logout करके दोबारा Login करें।");
      const { data: invoice, error } = await client.from("invoices")
        .select("id,invoice_no,invoice_type,invoice_date,party_id,discount,status,invoice_items(product_id,quantity,rate,gst_percent)")
        .eq("id", id).eq("owner_id", businessOwnerId).eq("status", "posted").single();
      if (error) throw error;
      if (!invoice) throw new Error("यह Posted Bill नहीं मिला।");
      if (!hasPermission(invoice.invoice_type === "sale" ? "sales" : "purchase")) throw new Error("इस Invoice को edit करने की अनुमति नहीं है।");
      $("invoiceType").value = invoice.invoice_type;
      $("invoiceType").dispatchEvent(new Event("change"));
      $("invoiceType").disabled = true;
      $("invoiceNumber").value = invoice.invoice_no || "";
      $("invoiceDate").value = invoice.invoice_date || "";
      $("invoiceDate").disabled = true;
      $("invoiceDiscount").value = Number(invoice.discount || 0);
      await loadInvoiceOptions(invoice.party_id);
      $("invoiceLines").innerHTML = "";
      (invoice.invoice_items || []).forEach(item => {
        const row = addInvoiceLine();
        if (!row) throw new Error("Invoice की Product line नहीं बन पाई। पेज Refresh करके फिर कोशिश करें।");
        const product = row.querySelector(".line-product");
        const quantity = row.querySelector(".line-qty");
        const rate = row.querySelector(".line-rate");
        const gst = row.querySelector(".line-gst");
        if (!product || !quantity || !rate || !gst) throw new Error("Product line के कुछ फ़ील्ड लोड नहीं हुए। पेज Refresh करके फिर कोशिश करें।");
        product.value = item.product_id || "";
        row.querySelector(".line-hsn").value = productsCache.find(p => p.id === product.value)?.hsn_code || "";
        quantity.value = item.quantity;
        rate.value = item.rate;
        gst.value = item.gst_percent;
      });
      if (!invoice.invoice_items?.length) addInvoiceLine();
      editingPostedInvoiceId = invoice.id;
      $("invoiceSubmitButton").textContent = "Update Posted Invoice";
      $("invoiceEditCancel").hidden = false;
      invoiceAmounts();
      setMessage("invoiceMessage", "Posted Invoice Correction mode में खुला है। बदलाव करके Update Posted Invoice दबाएँ।");
    } catch (error) {
      if ($("invoiceType")) $("invoiceType").disabled = false;
      if ($("invoiceDate")) $("invoiceDate").disabled = false;
      editingPostedInvoiceId = null;
      setMessage("invoiceMessage", "बिल नहीं खुला: " + (error?.message || String(error)), true);
    }
    $("invoiceForm").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  async function editDraftInvoice(id) {
    const { data: invoice, error } = await client.from("invoices").select("id,invoice_no,invoice_type,invoice_date,party_id,discount,status,invoice_items(product_id,quantity,rate,gst_percent)").eq("id", id).eq("owner_id", businessOwnerId).eq("status", "draft").single();
    if (error) return setMessage("invoiceMessage", "Draft नहीं खुला: " + error.message, true);
    if (!hasPermission(invoice.invoice_type === "sale" ? "sales" : "purchase")) return alert("इस Invoice को edit करने की अनुमति नहीं है।");
    $("invoiceType").value = invoice.invoice_type;
    $("invoiceType").dispatchEvent(new Event("change"));
    $("invoiceNumber").value = invoice.invoice_no || "";
    $("invoiceDate").value = invoice.invoice_date || "";
    $("invoiceDiscount").value = Number(invoice.discount || 0);
    await loadInvoiceOptions(invoice.party_id);
    $("invoiceLines").innerHTML = "";
    (invoice.invoice_items || []).forEach(item => {
      const row = addInvoiceLine();
      row.querySelector(".line-product").value = item.product_id || "";
      row.querySelector(".line-hsn").value = productsCache.find(p => p.id === item.product_id)?.hsn_code || "";
      row.querySelector(".line-qty").value = item.quantity;
      row.querySelector(".line-rate").value = item.rate;
      row.querySelector(".line-gst").value = item.gst_percent;
    });
    if (!invoice.invoice_items?.length) addInvoiceLine();
    editingInvoiceId = invoice.id;
    $("invoiceSubmitButton").textContent = "Update Draft Invoice";
    $("invoiceEditCancel").hidden = false;
    invoiceAmounts();
    setMessage("invoiceMessage", "Draft edit mode में खुल गया है। बदलाव करके Update Draft Invoice दबाएँ।");
    $("invoiceForm").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function cancelInvoiceEdit() {
    editingInvoiceId = null;
    editingPostedInvoiceId = null;
    $("invoiceType").disabled = false;
    $("invoiceDate").disabled = false;
    $("invoiceForm").reset();
    $("invoiceDate").value = new Date(Date.now() - new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
    $("invoiceDiscount").value = "0";
    $("invoiceLines").innerHTML = "";
    addInvoiceLine();
    $("invoiceSubmitButton").textContent = "Save Draft Invoice";
    $("invoiceEditCancel").hidden = true;
    loadInvoiceOptions();
    invoiceAmounts();
  }
  function compareInvoiceRegisterRows(a, b) {
    const dateOrder = String(b.invoice_date || "").localeCompare(String(a.invoice_date || ""));
    if (dateOrder) return dateOrder;
    const suffix = value => {
      const match = String(value || "").match(/(\d+)$/);
      return match ? Number(match[1]) : null;
    };
    const aNo = suffix(a.invoice_no), bNo = suffix(b.invoice_no);
    if (aNo !== null && bNo !== null && aNo !== bNo) return bNo - aNo;
    return String(b.invoice_no || "").localeCompare(String(a.invoice_no || ""), undefined, { numeric: true, sensitivity: "base" });
  }

  async function loadDraftInvoices() {
    const data = await fetchAllRows(() => client.from("invoices")
      .select("id,invoice_no,invoice_type,invoice_date,subtotal,tax_amount,total_amount,status,parties(name,phone)")
      .eq("owner_id", businessOwnerId).in("status", ["draft","posted"])
      .order("invoice_date", { ascending: false }));
    const renderRegister = (rows, type) => rows.length ? [...rows].sort(compareInvoiceRegisterRows).map(row => {
      const permission = type === "sale" ? "sales" : "purchase";
      const canEdit = hasPermission(permission);
      const openButton = `<button class="table-action" data-open-invoice="${row.id}" data-invoice-status="${row.status}" data-invoice-type="${row.invoice_type}">${canEdit ? "Open / Edit" : "Open Bill"}</button> `;
      const actions = row.status === "draft"
        ? openButton + (canEdit
          ? `<button class="table-action danger" data-delete-draft-invoice="${row.id}" data-invoice-type="${row.invoice_type}">Delete</button> <button class="table-action" data-post-invoice="${row.id}" data-invoice-type="${row.invoice_type}">Post</button>`
          : "अनुमति नहीं")
        : openButton + `<button class="table-action" data-print-invoice="${row.id}">Print</button> ${type === "sale" ? `<button class="table-action" data-share-invoice="${row.id}">WhatsApp Details</button>` : ""}`;
      return `<tr><td><strong>${escapeHtml(row.invoice_no)}</strong></td><td>${escapeHtml(row.invoice_date)}</td><td>${escapeHtml(row.parties?.name || "—")}</td><td>${money(row.subtotal)}</td><td>${money(row.tax_amount)}</td><td>${money(row.total_amount)}</td><td>${row.status === "draft" ? "Draft" : "Posted"}</td><td>${actions}</td></tr>`;
    }).join("") : '<tr><td colspan="8">अभी कोई रिकॉर्ड नहीं है।</td></tr>';
    const salesRows = (data || []).filter(row => row.invoice_type === "sale");
    const postedSalesRows = salesRows.filter(row => row.status === "posted");
    const postedSalesTotal = postedSalesRows.reduce((sum, row) => sum + Number(row.total_amount || 0), 0);
    $("salesRegisterTotal").textContent = money(postedSalesTotal);
    $("salesRegisterCount").textContent = postedSalesRows.length.toLocaleString("en-IN");
    const purchaseRows = (data || []).filter(row => row.invoice_type === "purchase");
    const postedPurchaseRows = purchaseRows.filter(row => row.status === "posted");
    const postedPurchaseTotal = postedPurchaseRows.reduce((sum, row) => sum + Number(row.total_amount || 0), 0);
    $("purchaseRegisterTotal").textContent = money(postedPurchaseTotal);
    $("purchaseRegisterCount").textContent = postedPurchaseRows.length.toLocaleString("en-IN");
    $("salesRegisterRows").innerHTML = renderRegister(salesRows, "sale");
    $("purchaseRegisterRows").innerHTML = renderRegister(purchaseRows, "purchase");

    // Bind edit actions directly to freshly-rendered buttons. This avoids relying
    // on delegated bubbling from a dynamically replaced table body in WebView.
    ["salesRegisterRows", "purchaseRegisterRows"].forEach(registerId => {
      const register = $(registerId);
      register.querySelectorAll("[data-open-invoice]").forEach(button => {
        button.addEventListener("click", async event => {
          event.preventDefault();
          event.stopPropagation();
          if (button.disabled) return;
          button.disabled = true;
          const originalText = button.textContent;
          button.textContent = "खोल रहे हैं…";
          try {
            const permission = button.dataset.invoiceType === "sale" ? "sales" : "purchase";
            if (hasPermission(permission)) {
              if (button.dataset.invoiceStatus === "draft") await editDraftInvoice(button.dataset.openInvoice);
              else await editPostedInvoice(button.dataset.openInvoice);
            } else {
              await printInvoice(button.dataset.openInvoice, false);
            }
          } catch (error) {
            setMessage("invoiceMessage", "Bill नहीं खुला: " + (error?.message || String(error)), true);
            $("invoiceForm").scrollIntoView({ behavior: "smooth", block: "start" });
          } finally {
            button.disabled = false;
            button.textContent = originalText;
          }
        });
      });
      register.querySelectorAll("[data-edit-posted-invoice]").forEach(button => {
        button.addEventListener("click", async event => {
          event.preventDefault();
          event.stopPropagation();
          if (button.disabled) return;
          button.disabled = true;
          const originalText = button.textContent;
          button.textContent = "खोल रहे हैं…";
          try {
            await editPostedInvoice(button.dataset.editPostedInvoice);
          } catch (error) {
            setMessage("invoiceMessage", "Correction नहीं खुला: " + (error?.message || String(error)), true);
            $("invoiceForm").scrollIntoView({ behavior: "smooth", block: "start" });
          } finally {
            button.disabled = false;
            button.textContent = originalText;
          }
        });
      });
      register.querySelectorAll("[data-edit-invoice]").forEach(button => {
        button.addEventListener("click", async event => {
          event.preventDefault();
          event.stopPropagation();
          if (button.disabled) return;
          button.disabled = true;
          try {
            await editDraftInvoice(button.dataset.editInvoice);
          } catch (error) {
            setMessage("invoiceMessage", "Draft Edit नहीं खुला: " + (error?.message || String(error)), true);
            $("invoiceForm").scrollIntoView({ behavior: "smooth", block: "start" });
          } finally {
            button.disabled = false;
          }
        });
      });
    });
  }
  async function postInvoice(id, button) {
    const permission = button?.dataset.invoiceType === "sale" ? "sales" : "purchase";
    if (!hasPermission(permission)) { alert("इस Invoice को Post करने की अनुमति नहीं है।"); return; }
    if (!confirm("इस Draft को Post करें? Posting के बाद Sales/Purchase totals और stock balance अपडेट होंगे।")) return;
    button.disabled = true;
    button.textContent = "Posting…";
    const { data, error } = await client.rpc("post_om_invoice", { p_invoice_id: id });
    if (error) {
      button.disabled = false;
      button.textContent = "Post";
      alert("Invoice Post नहीं हुआ: " + error.message);
      return;
    }
    try {
      await refreshAfterAccountingMutation();
    } catch (refreshError) {
      setMessage("businessMessage", "Invoice Post हो गया है, लेकिन कुछ रिपोर्ट Refresh नहीं हुईं: " + (refreshError.message || "डेटा Refresh करें।"), true);
    }
    alert("Invoice " + (data?.invoice_no || "") + " सफलतापूर्वक Posted हो गया। Stock भी अपडेट हो गया है।");
  }
  async function printInvoice(id, autoPrint = true) {
    const win = window.open("", "_blank");
    if (!win) { alert("Print window blocked. कृपया इस साइट के लिए pop-ups allow करें।"); return; }
    const { data: inv, error } = await client.from("invoices")
      .select("*,parties(name,address,gstin,phone),invoice_items(quantity,rate,gst_percent,amount,description,products(name,hsn_code,unit))")
      .eq("id", id).eq("owner_id", businessOwnerId).single();
    if (error) { win.close(); alert("Invoice load नहीं हुआ: " + error.message); return; }
    const { data: biz } = await client.from("businesses").select("business_name,address,phone,gstin").eq("owner_id", businessOwnerId).maybeSingle();
    const party = inv.parties || {}, businessName = biz?.business_name || "OM TRADERS";
    const taxableTotal = Number(inv.subtotal || 0), gstTotal = Number(inv.tax_amount || 0);
    const discount = Number(inv.discount || 0), grandTotal = Number(inv.total_amount || 0);
    const adjustment = Math.round((grandTotal-taxableTotal-gstTotal+discount)*100)/100;
    const sellerState = String(biz?.gstin || "").trim().slice(0,2);
    const buyerState = String(party.gstin || "").trim().slice(0,2);
    const taxMode = /^\d{2}$/.test(sellerState) && /^\d{2}$/.test(buyerState)
      ? (sellerState === buyerState ? "intra" : "inter") : "unknown";
    const taxHeaders = taxMode === "intra"
      ? '<th colspan="2">CGST</th><th colspan="2">SGST</th>'
      : taxMode === "inter" ? '<th colspan="2">IGST</th>' : '<th colspan="2">GST (State not verified)</th>';
    const itemList = inv.invoice_items || [];
    const itemBaseTotal = itemList.reduce((sum,item)=>sum+Number(item.amount||0),0);
    let discountAllocated = 0, cumulativeItemBase = 0, cgstTotal = 0, sgstTotal = 0, igstTotal = 0, unknownGstTotal = 0;
    const rows = itemList.map((item,i) => {
      const base = Number(item.amount||0), rate = Number(item.gst_percent||0);
      cumulativeItemBase += base;
      const lineDiscount = i === itemList.length-1
        ? Number((discount-discountAllocated).toFixed(2))
        : (itemBaseTotal ? Number((discount*cumulativeItemBase/itemBaseTotal).toFixed(2))-discountAllocated : 0);
      discountAllocated += lineDiscount;
      const taxable = Math.max(0,Number((base-lineDiscount).toFixed(2)));
      const tax = Number((taxable*rate/100).toFixed(2));
      let taxCells = "";
      if (taxMode === "intra") {
        const cgst = Number((tax/2).toFixed(2)), sgst = Number((tax-cgst).toFixed(2));
        cgstTotal += cgst; sgstTotal += sgst;
        taxCells = '<td class="c">'+(rate/2).toFixed(2)+'%</td><td class="n">'+cgst.toFixed(2)+'</td><td class="c">'+(rate/2).toFixed(2)+'%</td><td class="n">'+sgst.toFixed(2)+'</td>';
      } else if (taxMode === "inter") {
        igstTotal += tax;
        taxCells = '<td class="c">'+rate.toFixed(2)+'%</td><td class="n">'+tax.toFixed(2)+'</td>';
      } else {
        unknownGstTotal += tax;
        taxCells = '<td class="c">'+rate.toFixed(2)+'%</td><td class="n">'+tax.toFixed(2)+'</td>';
      }
      return '<tr><td class="c">'+(i+1)+'</td><td><b>'+escapeHtml(item.description||item.products?.name||'')+'</b></td><td class="c">'+escapeHtml(item.products?.hsn_code||'—')+'</td><td class="n">'+Number(item.quantity).toLocaleString('en-IN')+'<small>'+escapeHtml(item.products?.unit||'')+'</small></td><td class="n">'+Number(item.rate).toFixed(2)+'</td>'+taxCells+'<td class="n">'+(taxable+tax).toFixed(2)+'</td></tr>';
    }).join("");
    const taxTotalsHtml = taxMode === "intra"
      ? '<div class="tr"><span>CGST</span><b>'+cgstTotal.toFixed(2)+'</b></div><div class="tr"><span>SGST</span><b>'+sgstTotal.toFixed(2)+'</b></div>'
      : taxMode === "inter"
        ? '<div class="tr"><span>IGST</span><b>'+igstTotal.toFixed(2)+'</b></div>'
        : '<div class="tr"><span>GST (State not verified)</span><b>'+unknownGstTotal.toFixed(2)+'</b></div>';
    const title=inv.invoice_type==="sale"?"TAX INVOICE":"PURCHASE BILL";
    const html='<!doctype html><html><head><meta charset="utf-8"><title>'+title+' '+escapeHtml(inv.invoice_no)+'</title><style>'+
      '@page{size:A4;margin:12mm}*{box-sizing:border-box}body{font:11px Arial,sans-serif;color:#171717;margin:0}.sheet{border:1px solid #888;min-height:270mm}'+
      '.top{display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid #777;min-height:86px}.brand{padding:12px}.brand h1{font-size:20px;margin:0 0 5px}.brand p{margin:3px 0;line-height:1.2}'+
      '.title{display:flex;flex-direction:column;align-items:flex-end;justify-content:center;padding:12px 16px}.title h2{font-size:25px;font-weight:400;margin:0 0 10px}'+
      '.meta{display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid #888}.meta>div{padding:8px 12px}.meta>div+div{border-left:1px solid #888}.mr{display:grid;grid-template-columns:105px 10px 1fr;margin:4px 0}'+
      '.label{background:#e9eaec;padding:6px 10px;font-weight:bold;border-bottom:1px solid #aaa}.bill{padding:10px 12px;min-height:75px;border-bottom:1px solid #888}.bill p{margin:3px 0}'+
      'table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:6px 5px;font-size:10px}th{background:#f0f1f3;text-align:center}.c{text-align:center}.n{text-align:right;white-space:nowrap}small{display:block}'+
      '.bottom{display:grid;grid-template-columns:55% 45%;min-height:145px}.notes{padding:12px;border-right:1px solid #999}.totals{padding:8px 12px}.tr{display:flex;justify-content:space-between;padding:4px 0;gap:10px}.grand{font-size:13px;border-top:1px solid #aaa;padding-top:7px}.balance{border-top:1px solid #aaa;padding-top:7px;font-size:13px}.words{font-weight:bold;font-style:italic;margin:8px 0}.sign{border-top:1px solid #999;min-height:75px;display:flex;justify-content:flex-end;padding:10px 16px;text-align:center}.sign div{width:42%;align-self:flex-end}@media print{body{print-color-adjust:exact;-webkit-print-color-adjust:exact}}'+
      '</style></head><body><div class="sheet"><div class="top"><div class="brand"><h1>'+escapeHtml(businessName)+'</h1><p>'+escapeHtml(biz?.address||'')+'</p><p>GSTIN: '+escapeHtml(biz?.gstin||'—')+'</p><p>'+escapeHtml(biz?.phone||'')+'</p></div>'+
      '<div class="title"><h2>'+title+'</h2><b># : '+escapeHtml(inv.invoice_no)+'</b><b>'+ (inv.status === "draft" ? "DRAFT" : "POSTED") +'</b></div></div><div class="meta"><div><div class="mr"><span>Invoice Date</span><b>:</b><strong>'+escapeHtml(inv.invoice_date||'')+'</strong></div><div class="mr"><span>Terms</span><b>:</b><strong>Due on Receipt</strong></div><div class="mr"><span>Due Date</span><b>:</b><strong>'+escapeHtml(inv.due_date||inv.invoice_date||'')+'</strong></div></div>'+
      '<div><div class="mr"><span>Place Of Supply</span><b>:</b><strong>'+escapeHtml(party.address||'—')+'</strong></div></div></div><div class="label">'+(inv.invoice_type==="sale"?"Bill To":"Supplier")+'</div>'+
      '<div class="bill"><b>'+escapeHtml(party.name||'')+'</b><p>'+escapeHtml(party.address||'')+'</p><p>GSTIN: '+escapeHtml(party.gstin||'—')+'</p><p>'+escapeHtml(party.phone||'')+'</p></div>'+
      '<table><thead><tr><th rowspan="2">#</th><th rowspan="2">Item &amp; Description</th><th rowspan="2">HSN/SAC</th><th rowspan="2">Qty</th><th rowspan="2">Rate</th>'+taxHeaders+'<th rowspan="2">Amount</th></tr><tr><th>%</th><th>Amt</th>'+(taxMode==="intra"?'<th>%</th><th>Amt</th>':'')+'</tr></thead><tbody>'+rows+'</tbody></table>'+
      '<div class="bottom"><div class="notes"><b>Total In Words</b><p class="words">Indian Rupee '+grandTotal.toLocaleString("en-IN",{minimumFractionDigits:2,maximumFractionDigits:2})+' Only</p><b>Notes</b><p>Thanks for your business.</p></div><div class="totals">'+
      '<div class="tr"><span>Sub Total</span><b>'+taxableTotal.toFixed(2)+'</b></div>'+taxTotalsHtml+
      (discount?'<div class="tr"><span>Discount</span><b>(-) '+discount.toFixed(2)+'</b></div>':'')+(adjustment?'<div class="tr"><span>Adjustment</span><b>'+adjustment.toFixed(2)+'</b></div>':'')+
      '<div class="tr grand"><b>Total</b><strong>₹'+grandTotal.toFixed(2)+'</strong></div><div class="tr"><span>Payment Made</span><b>0.00</b></div><div class="tr balance"><b>Balance Due</b><strong>₹'+grandTotal.toFixed(2)+'</strong></div></div></div>'+
      '<div class="sign"><div>For '+escapeHtml(businessName)+'<br><br><br><b>Authorized Signature</b></div></div></div><script>'+(autoPrint?'window.onload=()=>window.print();':'')+'<\/script></body></html>';
    win.document.write(html); win.document.close();
  }

  function openWhatsAppComposer(phone, message, popup) {
    const digits = String(phone || "").replace(/\D/g, "");
    const number = digits.length === 10 ? "91" + digits : (digits.length === 12 && digits.startsWith("91") ? digits : "");
    const url = "https://wa.me/" + number + "?text=" + encodeURIComponent(message);
    if (popup && !popup.closed) popup.location.href = url;
    else if (confirm("WhatsApp खोलने के लिए OK दबाएँ। संदेश भेजने से पहले आप उसे जाँच सकते हैं।")) window.location.href = url;
  }

  async function shareInvoiceWhatsApp(id) {
    const popup = window.open("about:blank", "_blank");
    const { data: inv, error } = await client.from("invoices")
      .select("invoice_no,invoice_type,invoice_date,total_amount,parties(name,phone)")
      .eq("id", id).eq("owner_id", businessOwnerId).eq("status", "posted").single();
    if (error || !inv || inv.invoice_type !== "sale") {
      if (popup && !popup.closed) popup.close();
      alert("Sales Invoice WhatsApp शेयर नहीं हो पाया: " + (error?.message || "यह Sales Invoice उपलब्ध नहीं है।"));
      return;
    }
    const { data: biz } = await client.from("businesses").select("business_name,phone").eq("owner_id", businessOwnerId).maybeSingle();
    const party = inv.parties || {};
    const businessName = biz?.business_name || "LekhaNova Business";
    const message = [
      "नमस्ते " + (party.name || "जी") + ",",
      businessName + " की ओर से आपका Sales Invoice विवरण:",
      "Invoice No.: " + inv.invoice_no,
      "Date: " + inv.invoice_date,
      "Total Amount: " + money(inv.total_amount),
      "कृपया भुगतान/बिल की पुष्टि करें। धन्यवाद।"
    ].join("\n");
    openWhatsAppComposer(party.phone, message, popup);
  }

  async function sharePaymentReminder(partyId) {
    const popup = window.open("about:blank", "_blank");
    const [partyResult, invoiceResult, transactionResult, businessResult] = await Promise.all([
      client.from("parties").select("id,name,phone,party_type").eq("id", partyId).eq("owner_id", businessOwnerId).single(),
      fetchAllRows(() => client.from("invoices").select("invoice_type,total_amount").eq("owner_id", businessOwnerId).eq("party_id", partyId).eq("status", "posted").order("invoice_date")).then(data=>({data,error:null})),
      fetchAllRows(() => client.from("transactions").select("transaction_type,amount").eq("owner_id", businessOwnerId).eq("party_id", partyId).order("transaction_date")).then(data=>({data,error:null})),
      client.from("businesses").select("business_name").eq("owner_id", businessOwnerId).maybeSingle()
    ]);
    const party = partyResult.data;
    if (partyResult.error || invoiceResult.error || transactionResult.error || !party) {
      if (popup && !popup.closed) popup.close();
      alert("Payment Reminder तैयार नहीं हुआ। " + (partyResult.error?.message || invoiceResult.error?.message || transactionResult.error?.message || "Party नहीं मिली।"));
      return;
    }
    if (!["customer","both"].includes(party.party_type)) {
      if (popup && !popup.closed) popup.close();
      alert("Reminder केवल Customer के बकाया के लिए उपलब्ध है।");
      return;
    }
    const sales = (invoiceResult.data || []).filter(x => x.invoice_type === "sale").reduce((sum,x) => sum + Number(x.total_amount || 0), 0);
    const receipts = (transactionResult.data || []).filter(x => x.transaction_type === "receipt").reduce((sum,x) => sum + Number(x.amount || 0), 0);
    const due = Math.max(0, Math.round((sales - receipts + Number.EPSILON) * 100) / 100);
    if (!due) {
      if (popup && !popup.closed) popup.close();
      alert("इस Customer का कोई बकाया नहीं है।");
      return;
    }
    const businessName = businessResult.data?.business_name || "LekhaNova Business";
    const message = [
      "नमस्ते " + (party.name || "जी") + ",",
      businessName + " की ओर से विनम्र Payment Reminder.",
      "आपके खाते में बकाया राशि: " + money(due),
      "कृपया सुविधा अनुसार भुगतान करें। यदि भुगतान कर चुके हैं तो इस संदेश को अनदेखा करें। धन्यवाद।"
    ].join("\n");
    openWhatsAppComposer(party.phone, message, popup);
  }

  async function loadTransactions() {
    const [tx, inv] = await Promise.all([
      fetchAllRows(() => client.from("transactions").select("id,party_id,transaction_type,transaction_date,amount,payment_mode,reference_no,parties(name)")
        .eq("owner_id",businessOwnerId).order("transaction_date",{ascending:false})).then(data=>({data,error:null})),
      fetchAllRows(() => client.from("invoices").select("party_id,invoice_type,total_amount").eq("owner_id",businessOwnerId).eq("status","posted")).then(data=>({data,error:null}))
    ]);
    if(tx.error) throw tx.error; if(inv.error) throw inv.error;
    const map=new Map();
    for(const p of partiesCache) map.set(p.id,{id:p.id,name:p.name,partyType:p.party_type,sales:0,purchases:0,receipts:0,payments:0});
    for(const i of inv.data||[]){const b=map.get(i.party_id)||{id:i.party_id,name:"",partyType:"",sales:0,purchases:0,receipts:0,payments:0};b[i.invoice_type==="sale"?"sales":"purchases"]+=Number(i.total_amount||0);map.set(i.party_id,b);}
    for(const t of tx.data||[]){const b=map.get(t.party_id)||{id:t.party_id,name:t.parties?.name||"",partyType:"",sales:0,purchases:0,receipts:0,payments:0};b[t.transaction_type==="receipt"?"receipts":"payments"]+=Number(t.amount||0);map.set(t.party_id,b);}
    $("outstandingRows").innerHTML=[...map.values()].map(b=>{const due=b.sales-b.receipts,pay=b.purchases-b.payments;const reminder=due>0&&["customer","both"].includes(b.partyType)?`<button class="table-action" data-remind-party="${b.id}">WhatsApp Reminder</button>`:"—";return `<tr><td><strong>${escapeHtml(b.name)}</strong></td><td>${money(due)}</td><td>${money(pay)}</td><td><strong>${money(due-pay)}</strong></td><td>${reminder}</td></tr>`;}).join("")||'<tr><td colspan="5">कोई रिकॉर्ड नहीं।</td></tr>';
    $("transactionRows").innerHTML=(tx.data||[]).map(t=>`<tr><td>${escapeHtml(t.transaction_date)}</td><td>${t.transaction_type==="receipt"?"Receipt":"Payment"}</td><td>${escapeHtml(t.parties?.name||"—")}</td><td>${money(t.amount)}</td><td>${escapeHtml(t.payment_mode||"—")}</td><td>${escapeHtml(t.reference_no||"—")}</td><td>${hasPermission(t.transaction_type==="receipt"?"sales":"purchase")?`<button class="table-action" data-edit-transaction="${t.id}">Edit</button>`:"—"}</td></tr>`).join("")||'<tr><td colspan="7">अभी कोई Payment / Receipt नहीं है।</td></tr>';
  }


  async function loadPartyLedger() {
    const partyId=$("ledgerParty").value;
    if(!partyId){$("ledgerRows").innerHTML='<tr><td colspan="6">Ledger देखने के लिए Party चुनें।</td></tr>';$("ledgerOpening").textContent=money(0);$("ledgerClosing").textContent=money(0);return;}
    const party=partiesCache.find(p=>p.id===partyId);
    const [invoices,tx]=await Promise.all([
      fetchAllRows(() => client.from("invoices").select("id,invoice_no,invoice_type,invoice_date,total_amount,status").eq("owner_id",businessOwnerId).eq("party_id",partyId).eq("status","posted").order("invoice_date")).then(data=>({data,error:null})),
      fetchAllRows(() => client.from("transactions").select("transaction_date,transaction_type,amount,payment_mode,reference_no,notes").eq("owner_id",businessOwnerId).eq("party_id",partyId).order("transaction_date")).then(data=>({data,error:null}))
    ]);
    if(invoices.error)throw invoices.error;if(tx.error)throw tx.error;
    const opening=Number(party?.opening_balance||0);
    const openingDebit=party?.party_type!=="supplier";
    const entries=[];
    for(const i of invoices.data||[]) entries.push({date:i.invoice_date,ref:i.invoice_no,type:i.invoice_type==="sale"?"Sales Invoice":"Purchase Bill",debit:i.invoice_type==="sale"?Number(i.total_amount):0,credit:i.invoice_type==="purchase"?Number(i.total_amount):0,sort:0});
    for(const t of tx.data||[]) entries.push({date:t.transaction_date,ref:t.reference_no||t.payment_mode||"—",type:t.transaction_type==="receipt"?"Receipt":"Payment",debit:t.transaction_type==="payment"?Number(t.amount):0,credit:t.transaction_type==="receipt"?Number(t.amount):0,sort:1});
    entries.sort((x,y)=>x.date.localeCompare(y.date)||x.sort-y.sort);
    let balance=openingDebit?opening:-opening;
    const openingText=opening===0?money(0):((openingDebit?"Dr ":"Cr ")+money(opening));
    let rows=entries.map(e=>{balance+=e.debit-e.credit;return {date:e.date,ref:e.ref,type:e.type,debit:e.debit,credit:e.credit,balance};});
    $("ledgerOpening").textContent=openingText;
    $("ledgerClosing").textContent=(balance>=0?"Dr ":"Cr ")+money(Math.abs(balance));
    $("ledgerRows").innerHTML=rows.length?rows.map(e=>`<tr><td>${escapeHtml(e.date)}</td><td>${escapeHtml(e.ref)}</td><td>${escapeHtml(e.type)}</td><td>${e.debit?money(e.debit):"—"}</td><td>${e.credit?money(e.credit):"—"}</td><td><strong>${e.balance>=0?"Dr ":"Cr "}${money(Math.abs(e.balance))}</strong></td></tr>`).join(""):'<tr><td colspan="6">इस Party के कोई Posted Invoice या Payment/Receipt नहीं हैं।</td></tr>';
    window.omLedgerExport=()=>{const lines=[["Date","Reference","Particulars","Debit INR","Credit INR","Balance"],["","Opening Balance",openingDebit?"Debit":"Credit",openingDebit?opening:0,openingDebit?0:opening,opening]];for(const e of rows)lines.push([e.date,e.ref,e.type,e.debit,e.credit,e.balance]);const csv=lines.map(row=>row.map(v=>'"'+String(v??"").replace(/"/g,'""')+'"').join(",")).join("\r\n");const blob=new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"});const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download="OMT-Ledger-"+(party?.name||"Party").replace(/[^a-z0-9-]/gi,"_")+".csv";link.click();URL.revokeObjectURL(url);};
  }

  async function loadAccountingReports() {
    // Employee report access is also enforced by the SECURITY INVOKER RPC and RLS.
    // The employee-access SQL migration must be applied before this permission is effective.
    if (!hasPermission("reports")) {
      setMessage("accountingReportsMessage", "आपके Login को Accounting Reports देखने की अनुमति नहीं है।");
      return;
    }
    setMessage("accountingReportsMessage","Journal Reports लोड हो रहे हैं…");
    const {data,error}=await client.rpc("get_om_financial_reports");
    if(error) throw error;
    const tb=data?.trial_balance||[], pnl=data?.profit_and_loss||[], bs=data?.balance_sheet||[];
    // Use the exact visible Trial Balance rows for the totals.
    const displayedDebits=Number(tb.reduce((sum,row)=>sum+Math.max(0,Number(row.net_debit||0)),0).toFixed(2));
    const displayedCredits=Number(tb.reduce((sum,row)=>sum+Math.max(0,-Number(row.net_debit||0)),0).toFixed(2));
    $("tbDebit").textContent=money(displayedDebits);
    $("tbCredit").textContent=money(displayedCredits);
    // Derive profit from the displayed P&L account balances. This prevents an
    // older database RPC from adding expenses to income (e.g. 1,468 + 1,460).
    const netProfit=Number(pnl.reduce((sum,row)=>{
      const amount=Number(row.amount||0);
      if(row.account_type==="income") return sum+amount;
      if(row.account_type==="expense") return sum-amount;
      return sum;
    },0).toFixed(2));
    $("pnlNet").textContent=money(netProfit);
    const trialBalanceIsBalanced=Math.abs(displayedDebits-displayedCredits)<0.01;
    $("tbStatus").textContent=trialBalanceIsBalanced?"Balanced":"Difference";
    $("tbStatus").style.color=trialBalanceIsBalanced?"#16834a":"#c0392b";
    $("trialBalanceRows").innerHTML=tb.length?tb.map(x=>{
      const net=Number(x.net_debit||0);
      return `<tr><td>${escapeHtml(x.account_code)}</td><td>${escapeHtml(x.account_name)}</td><td>${escapeHtml(x.account_type)}</td><td>${net>0?money(net):"—"}</td><td>${net<0?money(-net):"—"}</td></tr>`;
    }).join(""):'<tr><td colspan="5">कोई Journal Entry नहीं है।</td></tr>';
    $("profitLossRows").innerHTML=pnl.length?pnl.map(x=>`<tr><td>${escapeHtml(x.account_name)}</td><td>${escapeHtml(x.account_type)}</td><td>${money(x.amount)}</td></tr>`).join(""):'<tr><td colspan="3">कोई आय/व्यय दर्ज नहीं है।</td></tr>';
    $("balanceSheetRows").innerHTML=bs.length?bs.map(x=>{
      const amount=x.account_name==="Current Period Profit"?netProfit:x.amount;
      return `<tr><td>${escapeHtml(x.account_name)}</td><td>${escapeHtml(x.account_type)}</td><td>${money(amount)}</td></tr>`;
    }).join(""):'<tr><td colspan="3">कोई Balance Sheet Entry नहीं है।</td></tr>';
    const profitCorrected=Math.abs(Number(data?.totals?.net_profit||0)-netProfit)>=0.01;
    setMessage("accountingReportsMessage",trialBalanceIsBalanced
      ?(profitCorrected?"रिपोर्ट अपडेट हुई। Net Profit को P&L से सही गणना करके दिखाया गया है; Database migration भी लागू करें।":"रिपोर्ट अपडेट हुई। Trial Balance बराबर है।")
      :"रिपोर्ट अपडेट हुई, लेकिन Trial Balance में अंतर है। कृपया Entries जाँचें।",!trialBalanceIsBalanced);
  }

  async function refreshAccountingReportsSafely() {
    try {
      await loadAccountingReports();
    } catch (e) {
      setMessage("accountingReportsMessage", "Accounting Reports लोड नहीं हुईं: " + (e.message || "Database error"), true);
    }
  }

  async function loadFinancialOverview() {
    setMessage("financialReportMessage", "वित्तीय सारांश लोड हो रहा है…");
    const [invoices, transactions] = await Promise.all([
      fetchAllRows(() => client.from("invoices").select("invoice_type,total_amount").eq("owner_id", businessOwnerId).eq("status", "posted").order("invoice_date")).then(data=>({data,error:null})),
      fetchAllRows(() => client.from("transactions").select("party_id,transaction_type,amount").eq("owner_id", businessOwnerId).order("transaction_date")).then(data=>({data,error:null}))
    ]);
    if (invoices.error) throw invoices.error;
    if (transactions.error) throw transactions.error;
    let sales = 0, purchases = 0;
    for (const row of invoices.data || []) {
      if (row.invoice_type === "sale") sales += Number(row.total_amount || 0);
      else if (row.invoice_type === "purchase") purchases += Number(row.total_amount || 0);
    }
    let receivable = 0, payable = 0;
    const partyIds = new Set((transactions.data || []).map(x => x.party_id));
    const [parties, allInvoices] = await Promise.all([
      fetchAllRows(() => client.from("parties").select("id,party_type").eq("owner_id", businessOwnerId).order("id")).then(data=>({data,error:null})),
      fetchAllRows(() => client.from("invoices").select("party_id,invoice_type,total_amount").eq("owner_id", businessOwnerId).eq("status", "posted").order("invoice_date")).then(data=>({data,error:null}))
    ]);
    if (parties.error) throw parties.error;
    if (allInvoices.error) throw allInvoices.error;
    const balances = new Map();
    for (const p of parties.data || []) balances.set(p.id, {type:p.party_type,sales:0,purchases:0,receipts:0,payments:0});
    for (const i of allInvoices.data || []) {
      const b=balances.get(i.party_id); if(!b) continue;
      if(i.invoice_type==="sale") b.sales+=Number(i.total_amount||0); else b.purchases+=Number(i.total_amount||0);
    }
    for (const t of transactions.data || []) {
      const b=balances.get(t.party_id); if(!b) continue;
      if(t.transaction_type==="receipt") b.receipts+=Number(t.amount||0); else b.payments+=Number(t.amount||0);
    }
    for (const b of balances.values()) {
      if(["customer","both"].includes(b.type)) receivable += b.sales-b.receipts;
      if(["supplier","both"].includes(b.type)) payable += b.purchases-b.payments;
    }
    $("finSales").textContent=money(sales);
    $("finPurchases").textContent=money(purchases);
    $("finDifference").textContent=money(sales-purchases);
    $("finPartyNet").textContent=money(receivable-payable);
    setMessage("financialReportMessage", "सारांश अपडेट हो गया। Sales − Purchase को Profit न समझें; इसमें अन्य खर्च, स्टॉक मूल्यांकन और समायोजन शामिल नहीं हैं।");
  }

  async function loadDayBook() {
    const from = $("reportFrom").value, to = $("reportTo").value;
    const [invoices,transactions] = await Promise.all([
      fetchAllRows(() => {
        let query=client.from("invoices").select("invoice_no,invoice_type,invoice_date,total_amount,parties(name)").eq("owner_id",businessOwnerId).eq("status","posted").order("invoice_date");
        if(from) query=query.gte("invoice_date",from);
        if(to) query=query.lte("invoice_date",to);
        return query;
      }),
      fetchAllRows(() => {
        let query=client.from("transactions").select("transaction_type,transaction_date,amount,payment_mode,reference_no,parties(name)").eq("owner_id",businessOwnerId).order("transaction_date");
        if(from) query=query.gte("transaction_date",from);
        if(to) query=query.lte("transaction_date",to);
        return query;
      })
    ]);
    const rows = (invoices || []).map(x => ({date:x.invoice_date,ref:x.invoice_no,type:x.invoice_type==="sale"?"Sales":"Purchase",party:x.parties?.name||"",amount:Number(x.total_amount||0),mode:""})).concat((transactions || []).map(x => ({date:x.transaction_date,ref:x.reference_no||"—",type:x.transaction_type==="receipt"?"Receipt":"Payment",party:x.parties?.name||"",amount:Number(x.amount||0),mode:x.payment_mode||""})));
    rows.sort((x,y) => x.date.localeCompare(y.date) || x.type.localeCompare(y.type));
    const totals = {Sales:0,Purchase:0,Receipt:0,Payment:0}; rows.forEach(x => { totals[x.type] += x.amount; });
    $("reportSales").textContent=money(totals.Sales); $("reportPurchase").textContent=money(totals.Purchase); $("reportReceipt").textContent=money(totals.Receipt); $("reportPayment").textContent=money(totals.Payment);
    $("dayBookRows").innerHTML = rows.length ? rows.map(x => "<tr><td>"+escapeHtml(x.date)+"</td><td>"+escapeHtml(x.ref)+"</td><td>"+escapeHtml(x.type)+"</td><td>"+escapeHtml(x.party)+"</td><td>"+money(x.amount)+"</td><td>"+escapeHtml(x.mode||"—")+"</td></tr>").join("") : '<tr><td colspan="6">इस अवधि में कोई रिकॉर्ड नहीं।</td></tr>';
    window.omDayBookExport = () => { const data=[["Date","Reference","Type","Party","Amount INR","Mode"]].concat(rows.map(x=>[x.date,x.ref,x.type,x.party,x.amount,x.mode])); const csv=data.map(r=>r.map(v=>'"'+String(v??"").replace(/"/g,'""')+'"').join(",")).join("\r\n"); const url=URL.createObjectURL(new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"})); const link=document.createElement("a"); link.href=url; link.download="OMT-Day-Book.csv"; link.click(); URL.revokeObjectURL(url); };
  }

  let gstReturnData = null;
  function gstSupplyType(buyerGstin, sellerGstin) {
    const buyerState=String(buyerGstin||"").trim().slice(0,2), sellerState=String(sellerGstin||"").trim().slice(0,2);
    if(!/^\d{2}$/.test(buyerState)||!/^\d{2}$/.test(sellerState)) return "Unverified";
    return buyerState===sellerState ? "Intra-state" : "Inter-state";
  }
  async function buildGstReturnSummary() {
    if(!hasPermission("reports")) return setMessage("gstReturnMessage","GST Return देखने की अनुमति नहीं है।",true);
    const from=$("gstReturnFrom").value,to=$("gstReturnTo").value;
    if(!from||!to||from>to) return setMessage("gstReturnMessage","सही From और To तारीख चुनें।",true);
    setMessage("gstReturnMessage","Posted invoices लोड हो रहे हैं…");
    const [businessResult,invoices]=await Promise.all([
      client.from("businesses").select("gstin").eq("owner_id",businessOwnerId).maybeSingle(),
      fetchAllRows(() => client.from("invoices").select("id,invoice_no,invoice_type,invoice_date,subtotal,discount,tax_amount,total_amount,parties(name,gstin)").eq("owner_id",businessOwnerId).eq("status","posted").gte("invoice_date",from).lte("invoice_date",to).order("invoice_date"))
    ]);
    if(businessResult.error) throw businessResult.error;
    const sellerGstin=String(businessResult.data?.gstin||"").trim();
    const rows=(invoices||[]).map(inv=>{
      const partyGstin=String(inv.parties?.gstin||"").trim();
      return {date:inv.invoice_date,invoice:inv.invoice_no,party:inv.parties?.name||"",gstin:partyGstin,
        taxable:Math.max(0,Number(inv.subtotal||0)-Number(inv.discount||0)),tax:Number(inv.tax_amount||0),
        type:gstSupplyType(partyGstin,sellerGstin),partyRegistration:partyGstin?"Registered":"Unregistered",kind:inv.invoice_type};
    });
    const sales=rows.filter(x=>x.kind==="sale"), purchases=rows.filter(x=>x.kind==="purchase");
    const totals=list=>list.reduce((a,x)=>{
      a.taxable+=x.taxable;a.tax+=x.tax;
      if(x.type==="Inter-state")a.igst+=x.tax;
      else if(x.type==="Intra-state"){const half=Number((x.tax/2).toFixed(2));a.cgst+=half;a.sgst+=Number((x.tax-half).toFixed(2));}
      else a.unknown+=x.tax;
      return a;
    },{taxable:0,tax:0,igst:0,cgst:0,sgst:0,unknown:0});
    const st=totals(sales),pt=totals(purchases);
    const b2cSales=sales.filter(x=>x.partyRegistration==="Unregistered");
    const unregisteredPurchases=purchases.filter(x=>x.partyRegistration==="Unregistered");
    const unregisteredPurchaseTax=unregisteredPurchases.reduce((sum,x)=>sum+x.tax,0);
    // An unregistered supplier's GST is not treated as eligible ITC. RCM, if applicable,
    // must be reviewed separately and cannot be inferred from the invoice alone.
    const registeredPurchaseTax=purchases.filter(x=>x.partyRegistration==="Registered").reduce((sum,x)=>sum+x.tax,0);
    gstReturnData={from,to,sellerGstin,sales,purchases,salesTotals:st,purchaseTotals:pt,b2cSales,unregisteredPurchases,unregisteredPurchaseTax,registeredPurchaseTax};
    $("gstr1Taxable").textContent=money(st.taxable);$("gstr1Tax").textContent=money(st.tax);$("gstr1Count").textContent=sales.length;
    $("gstr1Unknown").textContent=sales.filter(x=>x.type==="Unverified").length;
    $("gstr1Rows").innerHTML=sales.length?sales.map(x=>"<tr><td>"+escapeHtml(x.date)+"</td><td>"+escapeHtml(x.invoice)+"</td><td>"+escapeHtml(x.party)+"</td><td>"+escapeHtml(x.gstin||"—")+"</td><td>"+money(x.taxable)+"</td><td>"+money(x.tax)+"</td><td>"+escapeHtml(x.partyRegistration==="Unregistered"?"B2C • Unregistered":x.type)+"</td></tr>").join(""):'<tr><td colspan="7">इस अवधि में Posted Sales Invoice नहीं है।</td></tr>';
    $("gstr3bOutward").textContent=money(st.taxable);$("gstr3bOutput").textContent=money(st.tax);
    $("gstr3bItc").textContent=money(0);$("gstr3bNet").textContent=money(st.tax);
    $("gstr3bRows").innerHTML=[
      ["Outward supplies (output tax)",st.taxable,st.igst,st.cgst,st.sgst,st.unknown],
      ["Registered purchase GST — ITC review only",purchases.filter(x=>x.partyRegistration==="Registered").reduce((v,x)=>v+x.taxable,0),0,0,0,registeredPurchaseTax],
      ["Unregistered purchase — ITC not claimed; RCM review",unregisteredPurchases.reduce((v,x)=>v+x.taxable,0),0,0,0,unregisteredPurchaseTax]
    ].map(r=>"<tr><td>"+r[0]+"</td><td>"+money(r[1])+"</td><td>"+money(r[2])+"</td><td>"+money(r[3])+"</td><td>"+money(r[4])+"</td><td>"+money(r[5])+"</td></tr>").join("");
    const notices=[];
    if(!sellerGstin)notices.push("Business GSTIN दर्ज नहीं है—यह return filing-ready नहीं है");
    if(st.unknown)notices.push("Output tax का IGST/CGST/SGST split GSTIN/Place of Supply से सत्यापित नहीं हुआ");
    if(unregisteredPurchases.length)notices.push(unregisteredPurchases.length+" Unregistered Purchase पर ITC शून्य रखा; RCM applicability अलग जाँचें");
    if(registeredPurchaseTax)notices.push("Registered supplier purchase का ITC भी GSTR-2B व पात्रता जाँच के बाद ही");
    setMessage("gstReturnMessage","Summary तैयार: "+sales.length+" Sales ("+b2cSales.length+" Unregistered/B2C) और "+purchases.length+" Purchase ("+unregisteredPurchases.length+" Unregistered)। "+notices.join("। "));
  }
  function downloadGstCsv(filename, matrix) {
    const csv=matrix.map(row=>row.map(v=>'"'+String(v??"").replace(/"/g,'""')+'"').join(",")).join("\r\n");
    const url=URL.createObjectURL(new Blob(["\uFEFF"+csv],{type:"text/csv;charset=utf-8"}));const link=document.createElement("a");link.href=url;link.download=filename;link.click();URL.revokeObjectURL(url);
  }
  function exportGstr1Csv(){if(!gstReturnData)return setMessage("gstReturnMessage","पहले Return Summary बनाएं।",true);downloadGstCsv("OMT-GSTR1-"+gstReturnData.from+"-"+gstReturnData.to+".csv",[["Period From","Period To","Seller GSTIN","Invoice Date","Invoice No","Customer","Customer GSTIN","Taxable Value","GST Amount","Supply Type"],...gstReturnData.sales.map(x=>[gstReturnData.from,gstReturnData.to,gstReturnData.sellerGstin,x.date,x.invoice,x.party,x.gstin,x.taxable,x.tax,x.partyRegistration==="Unregistered"?"B2C - Unregistered":x.type])]);}
  function exportGstr3bCsv(){if(!gstReturnData)return setMessage("gstReturnMessage","पहले Return Summary बनाएं।",true);const s=gstReturnData.salesTotals;downloadGstCsv("OMT-GSTR3B-"+gstReturnData.from+"-"+gstReturnData.to+".csv",[["Period From","Period To","Section","Taxable Value","IGST","CGST","SGST","Unverified GST","ITC Treatment"],[gstReturnData.from,gstReturnData.to,"Outward supplies",s.taxable,s.igst,s.cgst,s.sgst,s.unknown,"Output tax"],[gstReturnData.from,gstReturnData.to,"Unregistered purchase",gstReturnData.unregisteredPurchases.reduce((v,x)=>v+x.taxable,0),"","","",gstReturnData.unregisteredPurchaseTax,"ITC not claimed; review RCM"],[gstReturnData.from,gstReturnData.to,"Registered purchase - verify GSTR-2B",gstReturnData.purchases.filter(x=>x.partyRegistration==="Registered").reduce((v,x)=>v+x.taxable,0),"","","",gstReturnData.registeredPurchaseTax,"Not auto-claimed"]]);}

  let gstr2bRows = [];
  function normalizeInvoiceKey(value){return String(value||"").trim().toUpperCase().replace(/[\s\-\/]/g,"");}
  function parseCsvText(text){
    const rows=[];let row=[],cell="",quoted=false;
    for(let i=0;i<text.length;i++){const ch=text[i];if(ch==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(ch===","&&!quoted){row.push(cell);cell="";}else if((ch==="\n"||ch==="\r")&&!quoted){if(ch==="\r"&&text[i+1]==="\n")i++;row.push(cell);if(row.some(v=>String(v).trim()))rows.push(row);row=[];cell="";}else cell+=ch;}
    row.push(cell);if(row.some(v=>String(v).trim()))rows.push(row);return rows;
  }
  function parseMoney(value){const n=Number(String(value??"").replace(/[₹,\s]/g,""));return Number.isFinite(n)?n:NaN;}
  function downloadGstr2bTemplate(){downloadGstCsv("OMT-GSTR2B-template.csv",[["supplier_gstin","invoice_no","invoice_date","taxable_value","igst","cgst","sgst","cess","itc_eligible"],["23ABCDE1234F1Z5","SUP-001","2026-12-01","1000","0","90","90","0","yes"]]);}
  async function importGstr2bCsv(file){
    if(!gstReturnData)return setMessage("gstr2bMessage","पहले GST Return Summary बनाएं।",true);
    if(!file)return;
    const matrix=parseCsvText(await file.text());
    if(matrix.length<2)throw new Error("CSV में header और कम-से-कम एक invoice row होना चाहिए।");
    const headers=matrix[0].map(x=>String(x).trim().toLowerCase());
    const required=["supplier_gstin","invoice_no","invoice_date","taxable_value","igst","cgst","sgst","itc_eligible"];
    const missing=required.filter(x=>!headers.includes(x));
    if(missing.length)throw new Error("CSV headers missing: "+missing.join(", "));
    const idx=Object.fromEntries(headers.map((x,i)=>[x,i]));
    gstr2bRows=matrix.slice(1).map((r,n)=>{
      const get=k=>String(r[idx[k]]??"").trim();
      const taxFields=["igst","cgst","sgst","cess"];
      const numericFields=["taxable_value","igst","cgst","sgst",...(idx.cess===undefined?[]:["cess"])];
      const numericValid=numericFields.every(k=>Number.isFinite(parseMoney(get(k))));
      const tax=taxFields.reduce((sum,k)=>sum+(idx[k]===undefined?0:(parseMoney(get(k))||0)),0);
      const taxable=parseMoney(get("taxable_value"));
      const raw=get("itc_eligible").toLowerCase();
      const eligible=["yes","y","true","1","eligible"].includes(raw)?true:["no","n","false","0","ineligible"].includes(raw)?false:null;
      return {row:n+2,gstin:get("supplier_gstin").toUpperCase().replace(/\s/g,""),invoice:get("invoice_no"),key:normalizeInvoiceKey(get("invoice_no")),date:get("invoice_date"),taxable,igst:parseMoney(get("igst")),cgst:parseMoney(get("cgst")),sgst:parseMoney(get("sgst")),cess:idx.cess===undefined?0:parseMoney(get("cess")),tax,eligible,numericValid};
    }).filter(x=>x.gstin||x.invoice);
    const books=gstReturnData.purchases, byKey=new Map();
    for(const b of books){const k=(b.gstin||"").toUpperCase()+"|"+normalizeInvoiceKey(b.invoice);if(!byKey.has(k))byKey.set(k,[]);byKey.get(k).push(b);}
    const compared=gstr2bRows.map(x=>{
      const candidates=byKey.get(x.gstin+"|"+x.key)||[];
      const b=candidates.shift()||null;
      let status="Not in Books";
      if(!x.gstin||!x.invoice||!x.date||!x.numericValid)status="Invalid CSV Row";
      else if(x.date<gstReturnData.from||x.date>gstReturnData.to)status="Outside Period";
      else if(b){const taxDiff=Math.abs(x.tax-b.tax),dateDiff=x.date&&b.date&&x.date!==b.date;status=taxDiff>1?"Tax Mismatch":dateDiff?"Date Mismatch":"Matched";}
      const flag=x.eligible===true?"Eligible (declared)":x.eligible===false?"Ineligible (declared)":"Eligibility not marked";
      return {...x,book:b,status,flag};
    });
    const matched=compared.filter(x=>x.status==="Matched").length;
    const mismatch=compared.filter(x=>x.status!=="Matched").length;
    const eligible=compared.filter(x=>x.status==="Matched"&&x.eligible===true).reduce((s,x)=>s+x.tax,0);
    const review=compared.filter(x=>x.status!=="Matched"||x.eligible!==true).length;
    $("gstr2bMatched").textContent=matched;$("gstr2bMismatch").textContent=mismatch;$("gstr2bEligible").textContent=money(eligible);$("gstr2bReview").textContent=review;
    $("gstr2bRows").innerHTML=compared.length?compared.map(x=>"<tr><td>"+escapeHtml(x.gstin)+"</td><td>"+escapeHtml(x.invoice)+"</td><td>"+money(x.tax)+"</td><td>"+(x.book?money(x.book.tax):"—")+"</td><td>"+escapeHtml(x.status)+"</td><td>"+escapeHtml(x.flag)+"</td></tr>").join(""):'<tr><td colspan="6">कोई valid invoice row नहीं मिली।</td></tr>';
    gstReturnData.gstr2b=compared;
    setMessage("gstr2bMessage","GSTR-2B reconciliation पूरी: "+matched+" matched, "+mismatch+" mismatch/missing। Eligible ITC केवल matched और CSV में explicitly eligible mark invoices का provisional total है।");
  }

  function exportGstr2bReconciliationCsv(){
    const rows=gstReturnData?.gstr2b;
    if(!rows?.length)return setMessage("gstr2bMessage","पहले GSTR-2B CSV upload करके reconciliation बनाएं।",true);
    const matrix=[["CSV Row","Supplier GSTIN","Invoice No","2B Invoice Date","2B Taxable Value","2B IGST","2B CGST","2B SGST","2B Cess","2B Total Tax","Books Invoice Date","Books Taxable Value","Books GST Total","Tax Difference","Match Status","ITC Flag","Provisional ITC"]];
    for(const x of rows){
      const book=x.book||{};
      const diff=x.book?Number((x.tax-Number(x.book.tax||0)).toFixed(2)):"";
      const provisional=x.status==="Matched"&&x.eligible===true?x.tax:0;
      matrix.push([x.row,x.gstin,x.invoice,x.date,x.taxable,x.igst,x.cgst,x.sgst,x.cess,x.tax,book.date||"",book.taxable??"",book.tax??"",diff,x.status,x.flag,provisional]);
    }
    downloadGstCsv("OMT-GSTR2B-Reconciliation-"+gstReturnData.from+"-"+gstReturnData.to+".csv",matrix);
    setMessage("gstr2bMessage","GSTR-2B reconciliation CSV report तैयार है। ITC राशि provisional है; final eligibility की जाँच जरूरी है।");
  }

  async function refreshMasters() {
    await loadWorkspaceData();
  }



  // Payroll is restricted to the business owner because compensation data is confidential.
  let payrollEmployeesCache=[], payrollItemsCache=[], currentPayrollRun=null, editingPayrollEmployeeId=null;
  const payrollToday=()=>{const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0");};
  async function loadPayroll(){
    if(currentRole!=="admin"||currentUser?.id!==businessOwnerId)return;
    if(!$("payrollMonth").value)$("payrollMonth").value=payrollToday();
    const {data,error}=await client.from("payroll_employees").select("id,employee_code,full_name,designation,joining_date,monthly_basic,monthly_hra,monthly_allowances,is_active").eq("owner_id",businessOwnerId).order("employee_code");
    if(error){
      if(/PGRST205|does not exist|schema cache|not found/i.test(String(error.code||"")+" "+String(error.message||""))){
        $("payrollEmployeeRows").innerHTML='<tr><td colspan="7">Payroll database migration लागू होने की प्रतीक्षा है।</td></tr>';
        setMessage("payrollEmployeeMessage","पहले Supabase SQL Editor में 20261208_salary_payroll.sql migration लागू करें।",true);
        setMessage("payrollRunMessage","Payroll database तैयार नहीं है। Migration लागू होने के बाद यहाँ Salary Run बनेगी।",true);
        return;
      }
      throw error;
    }
    payrollEmployeesCache=data||[];renderPayrollEmployees();
    if(currentPayrollRun){const {data:run,error:runError}=await client.from("payroll_runs").select("id,pay_month,working_days,status").eq("owner_id",businessOwnerId).eq("id",currentPayrollRun.id).maybeSingle();if(runError)throw runError;if(run)await loadPayrollRun(run);}
  }
  function renderPayrollEmployees(){
    $("payrollEmployeeRows").innerHTML=payrollEmployeesCache.length?payrollEmployeesCache.map(e=>'<tr><td><strong>'+escapeHtml(e.employee_code)+'</strong></td><td>'+escapeHtml(e.full_name)+'<small class="cell-sub">'+escapeHtml(e.designation||"—")+'</small></td><td>'+money(e.monthly_basic)+'</td><td>'+money(e.monthly_hra)+'</td><td>'+money(e.monthly_allowances)+'</td><td>'+(e.is_active?"Active":"Inactive")+'</td><td><button class="table-action" data-payroll-edit="'+e.id+'">Edit</button> <button class="table-action" data-payroll-toggle="'+e.id+'" data-active="'+e.is_active+'">'+(e.is_active?"Deactivate":"Activate")+'</button></td></tr>').join(""):'<tr><td colspan="7">अभी Payroll Employee नहीं है।</td></tr>';
    $("payrollEmployeeCount").textContent=payrollEmployeesCache.filter(e=>e.is_active).length.toLocaleString("en-IN");
  }
  async function loadPayrollRun(run){
    currentPayrollRun=run;$("payrollMonth").value=String(run.pay_month).slice(0,7);$("payrollWorkingDays").value=run.working_days;
    const {data,error}=await client.from("payroll_items").select("*").eq("owner_id",businessOwnerId).eq("payroll_run_id",run.id).order("employee_code");
    if(error)throw error;payrollItemsCache=data||[];renderPayrollRun();
  }
  function calcPayrollRow(row){
    const days=Math.max(1,Number($("payrollWorkingDays").value||1)),paid=Math.min(days,Math.max(0,Number(row.querySelector("[data-paid-days]").value||0))),factor=paid/days;
    const basic=Number(row.dataset.fullBasic||0)*factor,hra=Number(row.dataset.fullHra||0)*factor,allow=Number(row.dataset.fullAllow||0)*factor;
    const val=k=>Math.max(0,Number(row.querySelector('[data-deduction="'+k+'"]').value||0));
    const net=Math.max(0,basic+hra+allow-val("pf")-val("esi")-val("pt")-val("tds")-val("other"));
    row.querySelector(".payroll-basic-pay").textContent=money(basic);row.querySelector(".payroll-hra-pay").textContent=money(hra);row.querySelector(".payroll-allowance-pay").textContent=money(allow);row.querySelector(".payroll-net").textContent=money(net);
    Object.assign(row.dataset,{basicPay:basic.toFixed(2),hraPay:hra.toFixed(2),allowPay:allow.toFixed(2),netPay:net.toFixed(2)});refreshPayrollTotals();
  }
  function refreshPayrollTotals(){
    const rows=[...$("payrollRows").querySelectorAll("[data-payroll-row]")],sum=rows.reduce((a,r)=>a+Number(r.dataset.netPay||0),0),paid=rows.filter(r=>r.dataset.status==="paid").reduce((a,r)=>a+Number(r.dataset.netPay||0),0);
    $("payrollNetTotal").textContent=money(sum);$("payrollPaidTotal").textContent=money(paid);$("payrollPendingTotal").textContent=money(Math.max(0,sum-paid));
  }
  function renderPayrollRun(){
    $("payrollRunTitle").textContent=currentPayrollRun?"Salary Register · "+new Date(String(currentPayrollRun.pay_month).slice(0,10)+"T00:00:00").toLocaleDateString("en-IN",{month:"long",year:"numeric"}):"Salary Register";
    $("payrollRows").innerHTML=payrollItemsCache.length?payrollItemsCache.map(e=>{
      const locked=e.payment_status==="paid",ded=[e.pf_deduction,e.esi_deduction,e.professional_tax,e.tds_deduction,e.other_deduction],keys=["pf","esi","pt","tds","other"];
      return '<tr data-payroll-row="'+e.id+'" data-status="'+(locked?"paid":"pending")+'" data-full-basic="'+Number(e.full_month_basic||0)+'" data-full-hra="'+Number(e.full_month_hra||0)+'" data-full-allow="'+Number(e.full_month_allowances||0)+'"><td><strong>'+escapeHtml(e.employee_name)+'</strong><small class="cell-sub">'+escapeHtml(e.employee_code)+'</small></td><td><input class="payroll-number" type="number" min="0" max="'+currentPayrollRun.working_days+'" step="0.5" value="'+Number(e.paid_days)+'" data-paid-days '+(locked?"disabled":"")+'></td><td class="payroll-basic-pay">'+money(e.basic_amount)+'</td><td class="payroll-hra-pay">'+money(e.hra_amount)+'</td><td class="payroll-allowance-pay">'+money(e.allowances_amount)+'</td>'+keys.map((k,i)=>'<td><input class="payroll-number" type="number" min="0" step="0.01" value="'+Number(ded[i]||0)+'" data-deduction="'+k+'" '+(locked?"disabled":"")+'></td>').join("")+'<td class="payroll-net"><strong>'+money(e.net_salary)+'</strong></td><td>'+(locked?'<span class="stock-status healthy">Paid</span>':'<span class="stock-status low">Pending</span>')+'</td><td><select class="payroll-mode" data-payment-mode '+(locked?"disabled":"")+'><option '+(e.payment_mode==="Bank"?"selected":"")+' value="Bank">Bank</option><option '+(e.payment_mode==="Cash"?"selected":"")+' value="Cash">Cash</option><option '+(e.payment_mode==="UPI"?"selected":"")+' value="UPI">UPI</option></select> <button class="table-action" type="button" data-payslip="'+e.id+'">Payslip</button> '+(!locked?'<button class="table-action" type="button" data-payroll-paid="'+e.id+'">Mark Paid</button>':"")+'</td></tr>';
    }).join(""):'<tr><td colspan="13">इस महीने की Payroll Run अभी नहीं बनी है।</td></tr>';
    $("payrollSaveButton").disabled=!payrollItemsCache.some(e=>e.payment_status!=="paid");refreshPayrollTotals();
  }
  async function createOrLoadPayrollRun(){
    if(currentRole!=="admin"||currentUser?.id!==businessOwnerId)throw Error("Payroll केवल Owner/Admin के लिए उपलब्ध है।");
    const selectedMonth=String($("payrollMonth")?.value||"").trim();
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth))throw Error("कृपया Salary Month में महीना चुनें।");
    const month=selectedMonth+"-01",days=Number($("payrollWorkingDays").value||0);
    if(!Number.isInteger(days)||days<1||days>31)throw Error("Working Days 1 से 31 के बीच होना चाहिए।");
    const active=payrollEmployeesCache.filter(e=>e.is_active);if(!active.length)throw Error("पहले कम से कम एक Active Payroll Employee जोड़ें।");
    let {data:run,error}=await client.from("payroll_runs").select("id,pay_month,working_days,status").eq("owner_id",businessOwnerId).eq("pay_month",month).maybeSingle();if(error)throw error;
    if(!run){const r=await client.from("payroll_runs").insert({owner_id:businessOwnerId,pay_month:month,working_days:days,status:"draft"}).select("id,pay_month,working_days,status").single();if(r.error)throw r.error;run=r.data;}
    else if(run.status==="draft"&&Number(run.working_days)!==days){const r=await client.from("payroll_runs").update({working_days:days}).eq("id",run.id).eq("owner_id",businessOwnerId).select("id,pay_month,working_days,status").single();if(r.error)throw r.error;run=r.data;}
    const existing=await client.from("payroll_items").select("payroll_employee_id").eq("owner_id",businessOwnerId).eq("payroll_run_id",run.id);if(existing.error)throw existing.error;
    const ids=new Set((existing.data||[]).map(x=>x.payroll_employee_id));
    const inserts=active.filter(e=>!ids.has(e.id)).map(e=>({owner_id:businessOwnerId,payroll_run_id:run.id,payroll_employee_id:e.id,employee_code:e.employee_code,employee_name:e.full_name,designation:e.designation,paid_days:run.working_days,full_month_basic:e.monthly_basic,full_month_hra:e.monthly_hra,full_month_allowances:e.monthly_allowances,basic_amount:e.monthly_basic,hra_amount:e.monthly_hra,allowances_amount:e.monthly_allowances,net_salary:Number(e.monthly_basic)+Number(e.monthly_hra)+Number(e.monthly_allowances),payment_status:"pending",payment_mode:"Bank"}));
    if(inserts.length&&run.status==="paid")throw Error("इस महीने का Payroll पूरा Paid हो चुका है। नए Employee के लिए पुरानी Run में बदलाव नहीं किया जा सकता।");if(inserts.length){const r=await client.from("payroll_items").insert(inserts);if(r.error)throw r.error;}
    await loadPayrollRun(run);setMessage("payrollRunMessage","Salary Run तैयार है। Paid Days और deductions जाँचकर Save करें।");
  }
  async function savePayrollRun(){
    if(!currentPayrollRun)throw Error("पहले Payroll Run खोलें।");
    const selectedWorkingDays=Number($("payrollWorkingDays").value||currentPayrollRun.working_days);
    if(!Number.isInteger(selectedWorkingDays)||selectedWorkingDays<1||selectedWorkingDays>31)throw Error("Working Days 1 से 31 के बीच होना चाहिए।");
    if(payrollItemsCache.some(item=>item.payment_status==="paid")&&selectedWorkingDays!==Number(currentPayrollRun.working_days))throw Error("किसी Employee की Salary Paid हो चुकी है; Working Days अब नहीं बदल सकते।");
    if(currentPayrollRun.status==="draft"&&selectedWorkingDays!==Number(currentPayrollRun.working_days)){
      const runUpdate=await client.from("payroll_runs").update({working_days:selectedWorkingDays}).eq("id",currentPayrollRun.id).eq("owner_id",businessOwnerId).select("id,pay_month,working_days,status").single();
      if(runUpdate.error)throw runUpdate.error;currentPayrollRun=runUpdate.data;
    }
    for(const row of [...$("payrollRows").querySelectorAll("[data-payroll-row]")].filter(r=>r.dataset.status!=="paid")){
      calcPayrollRow(row);const val=k=>Math.max(0,Number(row.querySelector('[data-deduction="'+k+'"]').value||0));
      const payload={paid_days:Math.min(Number($("payrollWorkingDays").value||currentPayrollRun.working_days),Math.max(0,Number(row.querySelector("[data-paid-days]").value||0))),basic_amount:Number(row.dataset.basicPay),hra_amount:Number(row.dataset.hraPay),allowances_amount:Number(row.dataset.allowPay),pf_deduction:val("pf"),esi_deduction:val("esi"),professional_tax:val("pt"),tds_deduction:val("tds"),other_deduction:val("other"),net_salary:Number(row.dataset.netPay),payment_mode:row.querySelector("[data-payment-mode]").value};
      const r=await client.from("payroll_items").update(payload).eq("id",row.dataset.payrollRow).eq("owner_id",businessOwnerId).eq("payroll_run_id",currentPayrollRun.id);if(r.error)throw r.error;
    }
    await loadPayrollRun(currentPayrollRun);setMessage("payrollRunMessage","Salary details सुरक्षित हो गईं।");
  }
  async function markPayrollItemPaid(id){
    if(!confirm("इस Employee की Salary को Paid दर्ज करें?"))return;await savePayrollRun();
    const r=await client.from("payroll_items").update({payment_status:"paid",paid_on:new Date().toISOString().slice(0,10)}).eq("id",id).eq("owner_id",businessOwnerId).eq("payroll_run_id",currentPayrollRun.id).eq("payment_status","pending");if(r.error)throw r.error;
    const pending=await client.from("payroll_items").select("id",{count:"exact",head:true}).eq("owner_id",businessOwnerId).eq("payroll_run_id",currentPayrollRun.id).eq("payment_status","pending");if(pending.error)throw pending.error;if((pending.count||0)===0){const completed=await client.from("payroll_runs").update({status:"paid"}).eq("id",currentPayrollRun.id).eq("owner_id",businessOwnerId);if(completed.error)throw completed.error;currentPayrollRun.status="paid";}await loadPayrollRun(currentPayrollRun);setMessage("payrollRunMessage","Salary Paid दर्ज हो गई।");
  }
  async function printPayrollSlip(id){
    const w=window.open("","_blank","width=820,height=900");if(!w){setMessage("payrollRunMessage","Payslip popup was blocked. Please allow popups in your browser.",true);return;}w.document.write("<!doctype html><html><head><title>Salary Slip</title></head><body></body></html>");
    await savePayrollRun();const item=payrollItemsCache.find(x=>x.id===id);if(!item){w.close();return;}
    const month=new Date(String(currentPayrollRun.pay_month).slice(0,10)+"T00:00:00").toLocaleDateString("en-IN",{month:"long",year:"numeric"}),b=await client.from("businesses").select("business_name,address").eq("owner_id",businessOwnerId).maybeSingle(),d=[item.pf_deduction,item.esi_deduction,item.professional_tax,item.tds_deduction,item.other_deduction].reduce((a,x)=>a+Number(x||0),0),earn=Number(item.basic_amount)+Number(item.hra_amount)+Number(item.allowances_amount);
    w.document.write('<!doctype html><html><head><title>Salary Slip</title><style>body{font:14px Arial;padding:32px;color:#172033}h1,h2{text-align:center}table{width:100%;border-collapse:collapse;margin-top:20px}td,th{border:1px solid #ccd4df;padding:9px;text-align:left}.total{font-weight:bold;background:#edf4f7}</style></head><body><h1>'+escapeHtml(b.data?.business_name||"LekhaNova")+'</h1><p style="text-align:center">'+escapeHtml(b.data?.address||"")+'</p><h2>Salary Slip · '+escapeHtml(month)+'</h2><p><b>Employee:</b> '+escapeHtml(item.employee_name)+' &nbsp; <b>Code:</b> '+escapeHtml(item.employee_code)+'</p><p><b>Designation:</b> '+escapeHtml(item.designation||"—")+' &nbsp; <b>Paid Days:</b> '+item.paid_days+'/'+currentPayrollRun.working_days+'</p><table><tr><th>Earnings</th><th>Amount</th><th>Deductions</th><th>Amount</th></tr><tr><td>Basic</td><td>'+money(item.basic_amount)+'</td><td>PF</td><td>'+money(item.pf_deduction)+'</td></tr><tr><td>HRA</td><td>'+money(item.hra_amount)+'</td><td>ESI</td><td>'+money(item.esi_deduction)+'</td></tr><tr><td>Allowances</td><td>'+money(item.allowances_amount)+'</td><td>Professional Tax</td><td>'+money(item.professional_tax)+'</td></tr><tr><td></td><td></td><td>TDS</td><td>'+money(item.tds_deduction)+'</td></tr><tr><td></td><td></td><td>Other</td><td>'+money(item.other_deduction)+'</td></tr><tr class="total"><td>Total Earnings</td><td>'+money(earn)+'</td><td>Total Deductions</td><td>'+money(d)+'</td></tr><tr class="total"><td colspan="3">Net Salary</td><td>'+money(item.net_salary)+'</td></tr></table><p style="margin-top:45px">Employee Signature ____________________ <span style="float:right">Authorized Signatory ____________________</span></p><script>window.onload=()=>window.print()<\/script></body></html>');w.document.close();
  }

  const EMPLOYEE_PERMISSION_KEYS = ["sales","purchase","stock","parties","vouchers","reports"];
  async function callEmployeeManager(payload) {
    const result = await client.functions.invoke("manage-employees", { body: payload });
    if (result.error) throw result.error;
    if (result.data?.error) throw new Error(result.data.error);
    return result.data;
  }
  async function loadEmployees() {
    if (currentRole !== "admin" || currentUser?.id !== businessOwnerId) return;
    const result = await callEmployeeManager({ action: "list" });
    const rows = result.employees || [];
    $("employeeRows").innerHTML = rows.length ? rows.map(employee => {
      const active = employee.is_active !== false;
      const permissions = EMPLOYEE_PERMISSION_KEYS.filter(key => employee.permissions?.[key] === true).join(", ") || "कोई अनुमति नहीं";
      return "<tr><td><strong>" + escapeHtml(employee.email || "Email unavailable") + "</strong></td><td>" +
        escapeHtml(employee.role || "employee") + "</td><td>" + escapeHtml(permissions) + "</td><td>" +
        (active ? "Active" : "Deactivated") + "</td><td><button class='table-action' data-employee-toggle='" +
        escapeHtml(employee.user_id) + "' data-active='" + (active ? "true" : "false") + "'>" +
        (active ? "Deactivate" : "Activate") + "</button></td></tr>";
    }).join("") : '<tr><td colspan="5">अभी कोई Employee नहीं है।</td></tr>';
  }
  async function inviteEmployee(event) {
    event.preventDefault();
    if (currentRole !== "admin" || currentUser?.id !== businessOwnerId) return;
    const email = $("employeeEmail").value.trim().toLowerCase();
    const permissions = {};
    EMPLOYEE_PERMISSION_KEYS.forEach(key => { permissions[key] = $("employeePermission_" + key).checked; });
    const button = $("inviteEmployeeButton");
    button.disabled = true;
    setMessage("employeeMessage", "Invitation भेजा जा रहा है…");
    try {
      await callEmployeeManager({ action: "invite", email, permissions });
      $("employeeEmail").value = "";
      EMPLOYEE_PERMISSION_KEYS.forEach(key => { $("employeePermission_" + key).checked = false; });
      setMessage("employeeMessage", "Invitation भेज दिया गया। Employee email से invite स्वीकार करके password सेट करेगा।");
      await loadEmployees();
    } catch (error) {
      setMessage("employeeMessage", "Invite नहीं हुआ: " + (error.message || error), true);
    } finally { button.disabled = false; }
  }
  async function toggleEmployee(userId, active) {
    if (currentRole !== "admin" || currentUser?.id !== businessOwnerId) return;
    if (!confirm(active ? "इस Employee का access बंद करें?" : "इस Employee का access फिर चालू करें?")) return;
    try {
      await callEmployeeManager({ action: active ? "deactivate" : "activate", user_id: userId });
      await loadEmployees();
      setMessage("employeeMessage", active ? "Employee access बंद कर दिया गया।" : "Employee access चालू कर दिया गया।");
    } catch (error) { setMessage("employeeMessage", "कार्य पूरा नहीं हुआ: " + (error.message || error), true); }
  }

  // Load only modules the signed-in member is allowed to read. Supabase RLS
  // remains authoritative; a denied module must not turn into a failed login.
  function showAppNotice(message, isError = true) {
    const notice = $("appStatusNotice");
    if (!notice) return;
    notice.textContent = message || "";
    notice.classList.toggle("hidden", !message);
    notice.classList.toggle("error", Boolean(message && isError));
  }

  // Optional modules must never turn a valid Supabase sign-in into a failed login.
  // Keep the workspace open and report each unavailable module independently.
  async function loadWorkspaceData() {
    const failures = [];
    const run = async (label, task) => {
      try { await task(); }
      catch (error) {
        failures.push(label + ": " + String(error?.message || error));
      }
    };
    const canReadParties = hasPermission("parties") || hasPermission("sales") || hasPermission("purchase");
    const canReadProducts = hasPermission("stock") || hasPermission("sales") || hasPermission("purchase");
    const canVoucher = hasPermission("sales") || hasPermission("purchase");

    await run("Dashboard", loadDashboard);
    if (currentRole === "admin" && currentUser?.id === businessOwnerId) {
      await run("Employee list", loadEmployees);
      await run("Salary Payroll", loadPayroll);
    }
    if (canReadParties) await run("Parties", loadParties);
    if (canReadProducts) await run("Products", loadProducts);

    if (canVoucher) {
      await run("Invoice options", loadInvoiceOptions);
      if (!document.querySelector(".invoice-line") && !$("invoiceForm").hidden) addInvoiceLine();
      await run("Draft invoices", loadDraftInvoices);
      await run("Payments/Receipts", loadTransactions);
    }
    if (hasPermission("vouchers")) {
      await run("Voucher ledgers", loadAccountingVoucherMasters);
      await run("Voucher register", loadAccountingVouchers);
      if (!document.querySelector(".accounting-voucher-line")) addAccountingVoucherLine();
    }
    if (hasPermission("reports")) {
      await run("Accounting reports", refreshAccountingReportsSafely);
      if (canReadParties) await run("Party ledger", loadPartyLedger);
      if (canVoucher) {
        await run("Day Book", loadDayBook);
        await run("Financial overview", loadFinancialOverview);
      }
    }
    showAppNotice(failures.length
      ? "Login सफल है, लेकिन कुछ मॉड्यूल लोड नहीं हुए। " + failures.join(" | ")
      : "");
  }

  // Refresh permitted views after an accounting mutation.
  async function refreshAfterAccountingMutation() {
    const tasks = [loadDashboard()];
    if (hasPermission("stock") || hasPermission("sales") || hasPermission("purchase")) tasks.push(loadProducts());
    if (hasPermission("sales") || hasPermission("purchase")) tasks.push(loadDraftInvoices(), loadTransactions());
    if (hasPermission("vouchers")) tasks.push(loadAccountingVouchers());
    if (hasPermission("reports")) {
      tasks.push(refreshAccountingReportsSafely());
      if (hasPermission("sales") || hasPermission("purchase")) tasks.push(loadDayBook(), loadFinancialOverview());
    }
    await Promise.all(tasks);
    if (hasPermission("reports") && (hasPermission("parties") || hasPermission("sales") || hasPermission("purchase"))) await loadPartyLedger();
  }

  // New accounting voucher engine. Posting is atomic and validated by a database RPC.
  async function loadAccountingVoucherMasters() {
    const { data, error } = await client.from("accounts")
      .select("id,account_code,account_name,account_type")
      .eq("owner_id", businessOwnerId)
      .order("account_code", { ascending: true });
    if (error) throw error;
    accountingAccountsCache = data || [];
    $("accountLedgerForm").hidden = currentRole !== "admin";
    renderAccountingLedgers();
    document.querySelectorAll(".accounting-voucher-account").forEach(select => {
      const selected = select.value;
      select.innerHTML = '<option value="">Ledger चुनें</option>' + accountingAccountsCache
        .map(a => '<option value="' + a.id + '">' + escapeHtml(a.account_code + " · " + a.account_name) + '</option>').join("");
      select.value = selected;
    });
  }
  function renderAccountingLedgers() {
    const body = $("accountLedgerRows");
    if (!body) return;
    const query = ($("accountLedgerSearch")?.value || "").trim().toLocaleLowerCase();
    const filtered = accountingAccountsCache.filter(a =>
      [a.account_code, a.account_name, a.account_type].some(value =>
        String(value || "").toLocaleLowerCase().includes(query)
      )
    );
    body.innerHTML = filtered.length ? filtered.map(a =>
      '<tr><td>' + escapeHtml(a.account_code) + '</td><td><strong>' + escapeHtml(a.account_name) +
      '</strong></td><td>' + escapeHtml(a.account_type) + '</td></tr>'
    ).join("") : '<tr><td colspan="3">इस खोज से कोई Ledger नहीं मिला।</td></tr>';
  }

  async function saveAccountingLedger(event) {
    event.preventDefault();
    if (currentRole !== "admin" || currentUser?.id !== businessOwnerId) {
      return setMessage("accountLedgerMessage", "केवल Business Owner नया Ledger बना सकता है।", true);
    }
    const code = $("accountLedgerCode").value.trim();
    const name = $("accountLedgerName").value.trim();
    const type = $("accountLedgerType").value;
    if (!/^[A-Za-z0-9._/-]{1,30}$/.test(code) || !name || name.length > 120) {
      return setMessage("accountLedgerMessage", "Ledger Code (1–30 अक्षर) और Name (1–120 अक्षर) सही भरें।", true);
    }
    if (accountingAccountsCache.some(a => String(a.account_code).toLowerCase() === code.toLowerCase())) {
      return setMessage("accountLedgerMessage", "यह Ledger Code पहले से मौजूद है।", true);
    }
    setMessage("accountLedgerMessage", "Ledger सेव हो रहा है…");
    const { error } = await client.from("accounts").insert({
      owner_id: businessOwnerId, account_code: code, account_name: name, account_type: type
    });
    if (error) return setMessage("accountLedgerMessage", "Ledger सेव नहीं हुआ: " + error.message, true);
    $("accountLedgerForm").reset();
    $("accountLedgerType").value = "expense";
    try {
      await loadAccountingVoucherMasters();
      setMessage("accountLedgerMessage", "नया Ledger सफलतापूर्वक सेव हुआ। अब Voucher में चुन सकते हैं।");
    } catch (refreshError) {
      setMessage("accountLedgerMessage", "Ledger सेव हुआ, लेकिन सूची Refresh नहीं हुई: " + refreshError.message, true);
    }
  }

  function addAccountingVoucherLine() {
    const row = document.createElement("div");
    row.className = "invoice-line form-row accounting-voucher-line";
    const options = '<option value="">Ledger चुनें</option>' + accountingAccountsCache
      .map(a => '<option value="' + a.id + '">' + escapeHtml(a.account_code + " · " + a.account_name) + '</option>').join("");
    row.innerHTML = '<div><label>Ledger *</label><select class="accounting-voucher-account" required>' + options + '</select></div>' +
      '<div><label>Debit (₹)</label><input class="accounting-voucher-debit" type="number" min="0" step="0.01" value="0"></div>' +
      '<div><label>Credit (₹)</label><input class="accounting-voucher-credit" type="number" min="0" step="0.01" value="0"></div>' +
      '<div><label>Memo</label><input class="accounting-voucher-memo" maxlength="160" placeholder="विवरण"></div>' +
      '<div><label>&nbsp;</label><button type="button" class="table-action remove-accounting-voucher-line">हटाएँ</button></div>';
    $("accountingVoucherLines").appendChild(row);
    row.querySelectorAll("input").forEach(input => input.addEventListener("input", updateAccountingVoucherTotals));
    row.querySelector(".remove-accounting-voucher-line").addEventListener("click", () => {
      if (document.querySelectorAll(".accounting-voucher-line").length <= 2) return alert("कम से कम दो Ledger lines जरूरी हैं।");
      row.remove(); updateAccountingVoucherTotals();
    });
    updateAccountingVoucherTotals();
  }
  // Quick templates for common expense and owner-capital journal entries.
  // They only preselect ledgers; the user must enter and verify the amount.
  function applyAccountingVoucherPreset(preset) {
    const cashOrBankCode = preset.endsWith("-bank") ? "1010" : "1000";
    const cashOrBank = accountingAccountsCache.find(a => String(a.account_code) === cashOrBankCode);
    const expense = accountingAccountsCache.find(a =>
      a.account_type === "expense" && /operating expenses/i.test(a.account_name || ""));
    const capital = accountingAccountsCache.find(a =>
      String(a.account_code) === "3000" || /owner capital/i.test(a.account_name || ""));
    const isExpense = preset.startsWith("expense-");
    const primary = isExpense ? expense : cashOrBank;
    const secondary = isExpense ? cashOrBank : capital;
    if (!primary || !secondary) {
      setMessage("accountingVoucherMessage",
        !cashOrBank ? (cashOrBankCode + " Cash/Bank ledger नहीं मिला।") :
        (isExpense ? "Operating Expenses ledger नहीं मिला।" : "Owner Capital ledger नहीं मिला।"),
        true);
      return;
    }
    $("accountingVoucherType").value = "journal";
    $("accountingVoucherNarration").value = isExpense
      ? (cashOrBankCode === "1000" ? "Operating expense paid in cash" : "Operating expense paid through bank")
      : (cashOrBankCode === "1000" ? "Owner capital introduced in cash" : "Owner capital introduced through bank");
    if (!$("accountingVoucherDate").value) {
      $("accountingVoucherDate").value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0,10);
    }
    $("accountingVoucherLines").innerHTML = "";
    addAccountingVoucherLine();
    addAccountingVoucherLine();
    const rows = [...document.querySelectorAll(".accounting-voucher-line")];
    rows[0].querySelector(".accounting-voucher-account").value = primary.id;
    rows[1].querySelector(".accounting-voucher-account").value = secondary.id;
    if (isExpense) {
      rows[0].querySelector(".accounting-voucher-debit").value = "0";
      rows[1].querySelector(".accounting-voucher-credit").value = "0";
    } else {
      rows[0].querySelector(".accounting-voucher-debit").value = "0";
      rows[1].querySelector(".accounting-voucher-credit").value = "0";
    }
    rows[0].querySelector(isExpense ? ".accounting-voucher-debit" : ".accounting-voucher-debit").focus();
    updateAccountingVoucherTotals();
    setMessage("accountingVoucherMessage", "Template तैयार है। दोनों Ledger की राशि भरें; Debit और Credit बराबर होने पर ही Post करें।");
  }

  function readAccountingVoucherLines() {
    return [...document.querySelectorAll(".accounting-voucher-line")].map(row => ({
      account_id: row.querySelector(".accounting-voucher-account").value,
      debit: Number(row.querySelector(".accounting-voucher-debit").value || 0),
      credit: Number(row.querySelector(".accounting-voucher-credit").value || 0),
      memo: row.querySelector(".accounting-voucher-memo").value.trim() || null
    }));
  }
  function updateAccountingVoucherTotals() {
    const lines = readAccountingVoucherLines();
    const debit = Number(lines.reduce((sum, line) => sum + line.debit, 0).toFixed(2));
    const credit = Number(lines.reduce((sum, line) => sum + line.credit, 0).toFixed(2));
    $("accountingVoucherDebit").textContent = money(debit);
    $("accountingVoucherCredit").textContent = money(credit);
    $("accountingVoucherDifference").textContent = money(Math.abs(debit - credit));
    return { debit, credit, difference: Number(Math.abs(debit - credit).toFixed(2)) };
  }
  async function loadAccountingVouchers() {
    // Keep legacy Sales/Purchase and Receipt/Payment posting paths intact.
    // They already create journal_entries; this register surfaces them without
    // writing duplicate entries into the new voucher tables.
    const canSales = hasPermission("sales");
    const canPurchase = hasPermission("purchase");
    const queries = [
      fetchAllRows(() => client.from("accounting_vouchers")
        .select("id,voucher_no,voucher_type,voucher_date,narration,total_debit,total_credit,status,created_at")
        .eq("owner_id", businessOwnerId).order("voucher_date", { ascending: false })).then(data=>({data,error:null})),
      (canSales || canPurchase)
        ? fetchAllRows(() => client.from("invoices").select("id,invoice_no,invoice_type,invoice_date,total_amount,created_at,parties(name)")
            .eq("owner_id", businessOwnerId).eq("status", "posted")
            .in("invoice_type", [ ...(canSales ? ["sale"] : []), ...(canPurchase ? ["purchase"] : []) ])
            .order("invoice_date", { ascending: false })).then(data=>({data,error:null}))
        : Promise.resolve({data:[],error:null}),
      (canSales || canPurchase)
        ? fetchAllRows(() => client.from("transactions").select("id,transaction_type,transaction_date,amount,reference_no,created_at,parties(name)")
            .eq("owner_id", businessOwnerId)
            .in("transaction_type", [ ...(canSales ? ["receipt"] : []), ...(canPurchase ? ["payment"] : []) ])
            .order("transaction_date", { ascending: false })).then(data=>({data,error:null}))
        : Promise.resolve({data:[],error:null})
    ];
    const [manual, invoices, transactions] = await Promise.all(queries);
    for (const result of [manual, invoices, transactions]) if (result.error) throw result.error;

    const rows = [
      ...(manual.data || []).map(v => ({
        id:v.id, source:"manual", date:v.voucher_date, number:v.voucher_no, type:({journal:"JOURNAL",contra:"CONTRA",payment:"PAYMENT",receipt:"RECEIPT",debit_note:"DEBIT NOTE",credit_note:"CREDIT NOTE"}[v.voucher_type] || v.voucher_type.toUpperCase()),
        narration:v.narration || "Manual accounting voucher",
        debit:Number(v.total_debit || 0), credit:Number(v.total_credit || 0), status:v.status
      })),
      ...(invoices.data || []).map(v => ({
        date:v.invoice_date, number:v.invoice_no,
        type:v.invoice_type === "sale" ? "SALES" : "PURCHASE",
        narration:(v.parties?.name || "Party") + " · Existing posted invoice",
        debit:Number(v.total_amount || 0), credit:Number(v.total_amount || 0), status:"posted"
      })),
      ...(transactions.data || []).map(v => ({
        id:v.id, source:"transaction", date:v.transaction_date,
        number:v.reference_no || ("TX-" + String(v.id).slice(0,8)),
        type:v.transaction_type.toUpperCase(),
        narration:(v.parties?.name || "Party") + " · Existing transaction",
        debit:Number(v.amount || 0), credit:Number(v.amount || 0), status:"posted"
      }))
    ].sort((a,b) => String(b.date).localeCompare(String(a.date)));

    $("accountingVoucherRows").innerHTML = rows.length ? rows.map(v =>
      '<tr><td>' + escapeHtml(v.date) +
      '</td><td><strong>' + escapeHtml(v.number) + '</strong></td><td>' + escapeHtml(v.type) +
      '</td><td>' + escapeHtml(v.narration) + '</td><td>' + money(v.debit) +
      '</td><td>' + money(v.credit) + '</td><td>' + escapeHtml(v.status) + '</td><td>' +
      (v.source==="manual" && hasPermission("vouchers") ? '<button class="table-action" data-edit-manual-voucher="' + escapeHtml(v.id) + '">Edit</button>' :
       v.source==="transaction" && hasPermission(v.type==="RECEIPT"?"sales":"purchase") ? '<button class="table-action" data-edit-transaction="' + escapeHtml(v.id) + '">Edit</button>' : "—") +
      '</td></tr>'
    ).join("") : '<tr><td colspan="8">अभी कोई Accounting Voucher नहीं है।</td></tr>';
  }

  async function saveAccountingVoucher(event) {
    event.preventDefault();
    if (!hasPermission("vouchers")) return setMessage("accountingVoucherMessage", "आपको Accounting Voucher बनाने की अनुमति नहीं है।", true);
    const lines = readAccountingVoucherLines();
    const totals = updateAccountingVoucherTotals();
    if (lines.length < 2 || lines.some(line => !line.account_id || line.debit < 0 || line.credit < 0 ||
        (line.debit > 0 && line.credit > 0) || (line.debit === 0 && line.credit === 0))) {
      return setMessage("accountingVoucherMessage", "हर Ledger line में Ledger चुनें और Debit या Credit में केवल एक सकारात्मक राशि भरें।", true);
    }
    if (totals.debit <= 0 || totals.difference > 0.009) {
      return setMessage("accountingVoucherMessage", "Voucher Post नहीं हुआ: कुल Debit और Credit बराबर होने चाहिए।", true);
    }
    const payload = {
      p_owner_id: businessOwnerId,
      p_voucher_no: $("accountingVoucherNo").value.trim(),
      p_voucher_type: $("accountingVoucherType").value,
      p_voucher_date: $("accountingVoucherDate").value,
      p_narration: $("accountingVoucherNarration").value.trim() || null,
      p_lines: lines
    };
    setMessage("accountingVoucherMessage", "Voucher validate और post हो रहा है…");
    const editing = Boolean(editingAccountingVoucherId);
    const { data, error } = await client.rpc(editing ? "update_om_accounting_voucher" : "create_om_accounting_voucher",
      editing ? { ...payload, p_voucher_id: editingAccountingVoucherId } : payload);
    if (error) return setMessage("accountingVoucherMessage", "Voucher " + (editing ? "Update" : "Post") + " नहीं हुआ: " + error.message, true);
    editingAccountingVoucherId = null;
    $("accountingVoucherForm").reset();
    $("accountingVoucherForm").querySelector('[data-cancel-voucher-edit]').hidden = true;
    $("accountingVoucherForm").querySelector('button[type="submit"]').textContent = "Save & Post Voucher";
    $("accountingVoucherDate").value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0,10);
    $("accountingVoucherLines").innerHTML = "";
    addAccountingVoucherLine(); addAccountingVoucherLine();
    try {
      await Promise.all([loadAccountingVouchers(), refreshAccountingReportsSafely()]);
      setMessage("accountingVoucherMessage", "Voucher " + (data?.voucher_no || payload.p_voucher_no) + (editing ? " सफलतापूर्वक Update हुआ।" : " सफलतापूर्वक Posted हुआ।"));
    } catch (refreshError) {
      setMessage("accountingVoucherMessage", "Voucher Posted हुआ, लेकिन reports refresh नहीं हुईं: " + refreshError.message, true);
    }
  }

  function invoiceAmounts() {
    const lines = [...$('invoiceLines').querySelectorAll('.invoice-line')].map((row, index) => {
      const product = row.querySelector('.line-product');
      const quantity = row.querySelector('.line-qty');
      const rate = row.querySelector('.line-rate');
      const gst = row.querySelector('.line-gst');
      if (!product || !quantity || !rate || !gst) {
        throw new Error(`Invoice की Product line ${index + 1} अधूरी है। कृपया बिल दोबारा खोलें।`);
      }
      return {
        productId: product.value,
        qty: Number(quantity.value || 0),
        rate: Number(rate.value || 0),
        gst: Number(gst.value || 0)
      };
    }).map(line => ({...line, amount: Number((line.qty * line.rate).toFixed(2))}));
    const subtotal = Number(lines.reduce((sum,line)=>sum+line.amount,0).toFixed(2));
    const discount = Number($('invoiceDiscount').value || 0);
    const appliedDiscount = Math.min(Math.max(discount,0),subtotal);
    let allocated = 0, cumulativeBase = 0;
    const taxableLines = lines.map((line,index) => {
      cumulativeBase += line.amount;
      const lineDiscount = index === lines.length-1
        ? Number((appliedDiscount-allocated).toFixed(2))
        : (subtotal ? Number((appliedDiscount*cumulativeBase/subtotal).toFixed(2))-allocated : 0);
      allocated += lineDiscount;
      const taxable = Math.max(0,Number((line.amount-lineDiscount).toFixed(2)));
      const tax = Number((taxable*line.gst/100).toFixed(2));
      return {...line,lineDiscount,taxable,tax};
    });
    const tax = Number(taxableLines.reduce((sum,line)=>sum+line.tax,0).toFixed(2));
    const total = Number(Math.max(0,subtotal+tax-appliedDiscount).toFixed(2));
    $('invoiceSubtotal').textContent=money(subtotal);
    $('invoiceTax').textContent=money(tax);
    $('invoiceGrandTotal').textContent=money(total);
    return {lines:taxableLines,subtotal,tax,discount,total};
  }
  function addInvoiceLine() {
    const row=document.createElement('div'); row.className='invoice-line form-row';
    const options='<option value="">Product चुनें</option>'+productsCache.map(p=>'<option value="'+p.id+'">'+escapeHtml(p.name)+'</option>').join('');
    row.innerHTML='<div><label>Product *</label><select class="line-product" required>'+options+'</select></div><div><label>HSN Code</label><input class="line-hsn" type="text" maxlength="20" readonly placeholder="Product चुनें"></div><div><label>Quantity *</label><input class="line-qty" type="number" min="0.001" step="0.001" value="1" required></div><div><label>Rate (₹) *</label><input class="line-rate" type="number" min="0" step="0.01" value="0" required></div><div><label>GST %</label><input class="line-gst" type="number" min="0" max="100" step="0.01" value="0" required></div><div><label>&nbsp;</label><button type="button" class="table-action remove-line">हटाएँ</button></div>';
    $('invoiceLines').appendChild(row);
    row.querySelector('.line-product').addEventListener('change',()=>{const p=productsCache.find(x=>x.id===row.querySelector('.line-product').value);row.querySelector('.line-hsn').value=p?.hsn_code||'';if(p){row.querySelector('.line-rate').value=$('invoiceType').value==='sale'?Number(p.sale_rate||0):Number(p.purchase_rate||0);row.querySelector('.line-gst').value=Number(p.gst_percent||0);}invoiceAmounts();});
    row.querySelectorAll('input').forEach(el=>el.addEventListener('input',invoiceAmounts));
    row.querySelector('.remove-line').addEventListener('click',()=>{if($('invoiceLines').querySelectorAll('.invoice-line').length===1)return alert('कम से कम एक Product लाइन जरूरी है।');row.remove();invoiceAmounts();});
    invoiceAmounts();
    return row;
  }


  const BACKUP_TABLES = ["businesses","parties","products","invoices","invoice_items","transactions","stock_movements","accounts","journal_entries","journal_entry_lines","accounting_vouchers","accounting_voucher_lines","invoice_edit_audit","payroll_employees","payroll_runs","payroll_items"];
  const BACKUP_BUCKET = "om-traders-backups";
  const backupDateStamp = () => { const d=new Date(); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10); };
  async function collectBusinessBackup() {
    const data = {};
    for (const table of BACKUP_TABLES) {
      const orderColumn = table === "businesses" ? "owner_id" : "id";
      try {
        const rows = await fetchAllRows(() => client.from(table)
          .select("*").eq("owner_id", businessOwnerId).order(orderColumn, { ascending: true }));
        data[table] = rows;
      } catch (error) {
        // Keep older deployments' backups working until the optional payroll migration is applied.
        if (/^payroll_(employees|runs|items)$/.test(table) && /PGRST205|does not exist|schema cache|not found/i.test(String(error?.code || "")+" "+String(error?.message || ""))) {
          data[table] = [];
        } else throw error;
      }
    }
    return { format:"om-traders-backup", version:1, ownerId:businessOwnerId, createdAt:new Date().toISOString(), data };
  }
  function downloadBackupFile(payload, filename) {
    const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));
    const a=document.createElement("a"); a.href=url; a.download=filename; a.click(); URL.revokeObjectURL(url);
  }
  async function pruneOldBusinessBackups() {
    const folder=businessOwnerId+"/";
    const {data,error}=await client.storage.from(BACKUP_BUCKET).list(folder,{limit:100,sortBy:{column:"name",order:"asc"}});
    if(error) throw error;
    const cutoff=new Date(); cutoff.setDate(cutoff.getDate()-30);
    const expired=(data||[]).filter(x=>/^om-traders-\d{4}-\d{2}-\d{2}\.json$/.test(x.name) && new Date(x.name.slice(11,21)+"T00:00:00")<cutoff).map(x=>folder+x.name);
    if(expired.length){const r=await client.storage.from(BACKUP_BUCKET).remove(expired);if(r.error)throw r.error;}
  }
  async function loadBackupHistory() {
    if(currentRole!=="admin" || currentUser?.id!==businessOwnerId) return;
    const {data,error}=await client.storage.from(BACKUP_BUCKET).list(businessOwnerId+"/",{limit:100,sortBy:{column:"name",order:"desc"}});
    if(error){$("backupHistory").innerHTML='<tr><td colspan="3">Backup Storage migration अभी लागू नहीं है।</td></tr>';return;}
    const rows=(data||[]).filter(x=>/^om-traders-\d{4}-\d{2}-\d{2}\.json$/.test(x.name));
    $("backupHistory").innerHTML=rows.length?rows.map(x=>'<tr><td>'+escapeHtml(x.name.slice(11,21))+'</td><td>'+(x.metadata?.size?(Number(x.metadata.size)/1024).toFixed(1)+" KB":"—")+'</td><td><button class="table-action" data-cloud-backup="'+escapeHtml(x.name)+'">Download</button></td></tr>').join(""):'<tr><td colspan="3">अभी कोई Cloud Backup नहीं है।</td></tr>';
  }
  async function runBusinessBackup({download=false,automatic=false}={}) {
    if(currentRole!=="admin" || !currentUser || currentUser.id!==businessOwnerId) throw new Error("Backup केवल Owner/Admin login से किया जा सकता है।");
    setMessage("backupMessage","डेटा सुरक्षित किया जा रहा है…");
    const payload=await collectBusinessBackup(), date=backupDateStamp(), filename="om-traders-"+date+".json";
    if(download) downloadBackupFile(payload,filename);
    const {error}=await client.storage.from(BACKUP_BUCKET).upload(businessOwnerId+"/"+filename,new Blob([JSON.stringify(payload)],{type:"application/json"}),{contentType:"application/json",upsert:true});
    if(error) throw new Error((download?"JSON file डाउनलोड हुई, लेकिन ":"")+"Cloud backup सेव नहीं हुआ: "+error.message+". पहले backup migration चलाएँ।");
    localStorage.setItem("om_backup_last_"+businessOwnerId,date);
    await pruneOldBusinessBackups(); await loadBackupHistory();
    setMessage("backupMessage",(automatic?"आज का Auto Backup":"Backup")+" Cloud में सुरक्षित है ("+date+")."+(download?" JSON डाउनलोड भी हुआ.":""));
  }
  async function maybeRunDailyBackup() {
    if(currentRole!=="admin" || !currentUser || currentUser.id!==businessOwnerId) return;
    if(localStorage.getItem("om_backup_last_"+businessOwnerId)===backupDateStamp()) return;
    try{await runBusinessBackup({automatic:true});}
    catch(e){setMessage("backupMessage","आज का Auto Backup पूरा नहीं हुआ: "+e.message,true);}
  }
  async function restoreBusinessBackup(file) {
    if(currentRole!=="admin" || !currentUser || currentUser.id!==businessOwnerId) throw new Error("Restore केवल Owner/Admin कर सकता है।");
    if(!file)return;
    const payload=JSON.parse(await file.text());
    if(payload?.format!=="om-traders-backup" || payload?.version!==1 || payload?.ownerId!==businessOwnerId || !payload?.data) throw new Error("यह Backup file इस व्यवसाय के Owner खाते की नहीं है।");
    if(!confirm("Restore से पहले वर्तमान डेटा का backup बनेगा। समान ID वाले records overwrite होंगे। जारी रखें?"))return;
    await runBusinessBackup();
    for(const table of BACKUP_TABLES){
      // Audit history is export-only: do not allow a client restore to forge audit records.
      if(table==="invoice_edit_audit") continue;
      const rows=payload.data[table]||[]; if(!rows.length)continue;
      const {error}=await client.from(table).upsert(rows,{onConflict:table==="businesses"?"owner_id":"id"});
      if(error)throw new Error(table+" restore नहीं हुआ: "+error.message);
    }
    await loadWorkspaceData(); setMessage("backupMessage","Restore पूरा हुआ। कृपया Stock और Reports जाँच लें।");
  }

  async function start() {
    const now = new Date();
    $("invoiceDate").value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0,10);
    $("transactionDate").value = $("invoiceDate").value;
    $("accountingVoucherDate").value = $("invoiceDate").value;
    $("gstReturnTo").value = $("invoiceDate").value;
    $("gstReturnFrom").value = $("invoiceDate").value.slice(0,7)+"-01";
    const today = $("invoiceDate").value;
    const fromDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000 - 29 * 86400000);
    $("reportFrom").value = fromDate.toISOString().slice(0,10);
    $("reportTo").value = today;
    if (!hasConfig) return showLogin("Supabase publishable/anon key अभी config.js में जोड़नी बाकी है।");
    if (!window.supabase?.createClient) return showLogin("Supabase library load नहीं हुई। Internet connection जाँचें और refresh करें।");
    client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
    const { data, error } = await client.auth.getSession();
    if (error) return showLogin(error.message);
    if (data.session?.user) {
      currentUser = data.session.user;
      if (isPasswordSetupLink()) return showPasswordSetup();
      try {
        await loadBusinessContext();
        showApp();
        await loadWorkspaceData();
      } catch (e) {
        if (currentUser) {
          showApp();
          showAppNotice("Login सफल है, लेकिन Business Context/डेटा लोड नहीं हुआ: " + startupErrorMessage(e));
        } else showLogin(startupErrorMessage(e));
      }
    } else showLogin();
    client.auth.onAuthStateChange((_event, session) => {
      currentUser = session?.user || null;
      businessOwnerId = null;
      currentRole = null;
      currentPermissions = {};
      if (!currentUser) showLogin();
      else if (isPasswordSetupLink() || _event === "PASSWORD_RECOVERY") showPasswordSetup();
      else {
        setTimeout(async () => {
          try {
            await loadBusinessContext();
            showApp();
            await loadWorkspaceData();
            await loadBackupHistory().catch(e => showAppNotice("Backup history लोड नहीं हुई: " + startupErrorMessage(e)));
            await maybeRunDailyBackup().catch(e => showAppNotice("Automatic backup नहीं चला: " + startupErrorMessage(e)));
          } catch (e) {
            if (currentUser) {
              showApp();
              showAppNotice("Login सफल है, लेकिन Business Context लोड नहीं हुआ: " + startupErrorMessage(e));
            } else showLogin(startupErrorMessage(e));
          }
        }, 0);
      }
    });
  }

  $("showCreateAccount").addEventListener("click", () => {
    $("loginForm").classList.add("hidden");
    $("showCreateAccount").classList.add("hidden");
    $("createAccountView").classList.remove("hidden");
    $("loginMessage").textContent = "";
  });
  $("backToLogin").addEventListener("click", () => {
    $("createAccountView").classList.add("hidden");
    $("loginForm").classList.remove("hidden");
    $("showCreateAccount").classList.remove("hidden");
    setMessage("signupMessage", "");
  });
  $("createAccountForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!hasConfig || !client) return setMessage("signupMessage", "अभी Supabase से कनेक्शन उपलब्ध नहीं है।", true);
    const businessName = $("signupBusinessName").value.trim();
    const ownerName = $("signupOwnerName").value.trim();
    const phone = $("signupPhone").value.trim();
    const email = $("signupEmail").value.trim();
    const password = $("signupPassword").value;
    if (password !== $("signupConfirmPassword").value) return setMessage("signupMessage", "दोनों Password एक जैसे नहीं हैं।", true);
    const button = $("createAccountForm").querySelector('button[type="submit"]');
    button.disabled = true;
    setMessage("signupMessage", "आपका अकाउंट बनाया जा रहा है…");
    try {
      const { data, error } = await client.auth.signUp({
        email, password,
        options: { data: { full_name: ownerName, business_name: businessName, phone } }
      });
      if (error) throw error;
      if (data.session) {
        setMessage("signupMessage", "अकाउंट बन गया। LekhaNova खुल रहा है…");
      } else {
        setMessage("signupMessage", "अकाउंट बन गया। अपने Email में verification link खोलें, फिर Login करें।");
      }
      $("createAccountForm").reset();
    } catch (error) {
      setMessage("signupMessage", error.message || "अकाउंट नहीं बन पाया।", true);
    } finally {
      button.disabled = false;
    }
  });

  $("loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!hasConfig) return showLogin("पहले config.js में Supabase publishable/anon key जोड़ें।");
    setMessage("loginMessage", "Login हो रहा है…");
    const { error } = await client.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value });
    if (error) setMessage("loginMessage", error.message, true);
  });
  $("passwordSetupForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!client || !currentUser) return setMessage("passwordSetupMessage", "Invitation link दोबारा खोलें और फिर प्रयास करें।", true);
    const password = $("newEmployeePassword").value;
    if (password !== $("confirmEmployeePassword").value)
      return setMessage("passwordSetupMessage", "दोनों Password एक जैसे नहीं हैं।", true);
    const button = $("saveEmployeePassword");
    button.disabled = true;
    setMessage("passwordSetupMessage", "Password सुरक्षित किया जा रहा है…");
    try {
      const { error } = await client.auth.updateUser({ password });
      if (error) throw error;
      passwordSetupCompleted = true;
      window.history.replaceState(null, document.title, window.location.pathname);
      $("passwordSetupForm").reset();
      $("passwordSetupView").classList.add("hidden");
      await loadBusinessContext();
      showApp();
      await loadWorkspaceData();
      setMessage("passwordSetupMessage", "Password सेट हो गया।");
    } catch (error) {
      setMessage("passwordSetupMessage", "Password सेट नहीं हुआ: " + (error.message || error), true);
    } finally {
      button.disabled = false;
    }
  });
  $("appRefreshButton").addEventListener("click", () => {
    const button = $("appRefreshButton");
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "↻ Refreshing…";
    button.setAttribute("aria-busy", "true");
    window.location.reload();
  });

  $("logoutButton").addEventListener("click", async () => { if (client) await client.auth.signOut(); });
  $("gatewayQuitButton")?.addEventListener("click", () => $("logoutButton").click());

  $("inviteEmployeeForm").addEventListener("submit", inviteEmployee);
  $("refreshEmployees").addEventListener("click", () => loadEmployees().catch(error =>
    setMessage("employeeMessage", "List load नहीं हुई: " + (error.message || error), true)));
  $("employeeRows").addEventListener("click", event => {
    const button = event.target.closest("[data-employee-toggle]");
    if (button) toggleEmployee(button.dataset.employeeToggle, button.dataset.active === "true");
  });
  $("payrollEmployeeForm").addEventListener("submit",async e=>{
    e.preventDefault();if(currentRole!=="admin"||currentUser?.id!==businessOwnerId)return;
    const oldEmployee=payrollEmployeesCache.find(x=>x.id===editingPayrollEmployeeId);const payload={owner_id:businessOwnerId,employee_code:$("payrollEmployeeCode").value.trim().toUpperCase(),full_name:$("payrollEmployeeName").value.trim(),designation:$("payrollDesignation").value.trim()||null,joining_date:$("payrollJoiningDate").value||null,monthly_basic:Number($("payrollBasic").value||0),monthly_hra:Number($("payrollHra").value||0),monthly_allowances:Number($("payrollAllowances").value||0),is_active:oldEmployee?oldEmployee.is_active:true};
    if(!payload.employee_code||!payload.full_name)return setMessage("payrollEmployeeMessage","Employee Code और Name जरूरी हैं।",true);
    const button=$("payrollEmployeeSave");button.disabled=true;
    try{const r=editingPayrollEmployeeId?await client.from("payroll_employees").update(payload).eq("id",editingPayrollEmployeeId).eq("owner_id",businessOwnerId):await client.from("payroll_employees").insert(payload);if(r.error)throw r.error;editingPayrollEmployeeId=null;$("payrollEmployeeForm").reset();$("payrollEmployeeSave").textContent="Save Employee";setMessage("payrollEmployeeMessage","Payroll Employee सेव हो गया।");await loadPayroll();}
    catch(err){setMessage("payrollEmployeeMessage","Employee सेव नहीं हुआ: "+err.message,true);}finally{button.disabled=false;}
  });
  $("payrollEmployeeRows").addEventListener("click",async e=>{
    const edit=e.target.closest("[data-payroll-edit]"),toggle=e.target.closest("[data-payroll-toggle]");
    if(edit){const x=payrollEmployeesCache.find(v=>v.id===edit.dataset.payrollEdit);if(!x)return;editingPayrollEmployeeId=x.id;$("payrollEmployeeCode").value=x.employee_code;$("payrollEmployeeName").value=x.full_name;$("payrollDesignation").value=x.designation||"";$("payrollJoiningDate").value=x.joining_date||"";$("payrollBasic").value=x.monthly_basic;$("payrollHra").value=x.monthly_hra;$("payrollAllowances").value=x.monthly_allowances;$("payrollEmployeeSave").textContent="Update Employee";$("payrollEmployeeName").focus();}
    if(toggle){const x=payrollEmployeesCache.find(v=>v.id===toggle.dataset.payrollToggle);if(!x)return;const active=toggle.dataset.active==="true";if(!confirm(active?"इस Payroll Employee को inactive करें?":"इस Payroll Employee को फिर active करें?"))return;const r=await client.from("payroll_employees").update({is_active:!active}).eq("id",x.id).eq("owner_id",businessOwnerId);if(r.error)setMessage("payrollEmployeeMessage",r.error.message,true);else await loadPayroll();}
  });
  $("payrollLoadRun").addEventListener("click",async()=>{try{await createOrLoadPayrollRun();}catch(err){setMessage("payrollRunMessage","Payroll Run नहीं खुली: "+err.message,true);}});
  $("payrollSaveButton").addEventListener("click",async()=>{try{await savePayrollRun();}catch(err){setMessage("payrollRunMessage","Payroll सेव नहीं हुआ: "+err.message,true);}});
  $("payrollRows").addEventListener("input",e=>{const row=e.target.closest("[data-payroll-row]");if(row)calcPayrollRow(row);});
  $("payrollRows").addEventListener("change",e=>{const row=e.target.closest("[data-payroll-row]");if(row)calcPayrollRow(row);});
  $("payrollWorkingDays").addEventListener("input",()=>{if(currentPayrollRun&&payrollItemsCache.some(item=>item.payment_status==="paid")&&Number($("payrollWorkingDays").value)!==Number(currentPayrollRun.working_days)){$("payrollWorkingDays").value=currentPayrollRun.working_days;setMessage("payrollRunMessage","Salary Paid होने के बाद Working Days नहीं बदल सकते।",true);return;}if(currentPayrollRun&&currentPayrollRun.status==="draft")$("payrollRows").querySelectorAll("[data-payroll-row]").forEach(calcPayrollRow);});
  $("payrollRows").addEventListener("click",async e=>{const paid=e.target.closest("[data-payroll-paid]"),slip=e.target.closest("[data-payslip]");try{if(paid)await markPayrollItemPaid(paid.dataset.payrollPaid);if(slip)await printPayrollSlip(slip.dataset.payslip);}catch(err){setMessage("payrollRunMessage","कार्य पूरा नहीं हुआ: "+err.message,true);}});

  $("businessForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (currentRole !== "admin") return setMessage("businessMessage", "केवल Admin Business Profile बदल सकता है।", true);
    setMessage("businessMessage", "Saving…");
    const payload = { owner_id: businessOwnerId, business_name: $("businessName").value.trim(),
      phone: $("businessPhone").value.trim() || null, gstin: $("businessGstin").value.trim().toUpperCase() || null,
      address: $("businessAddress").value.trim() || null };
    const { error } = await client.from("businesses").upsert(payload, { onConflict: "owner_id" });
    if (error) return setMessage("businessMessage", error.message, true);
    setMessage("businessMessage", "Business profile saved.");
    await loadDashboard();
  });

  for (const [formId, kind] of [["partyForm","party"],["productForm","product"]]) {
    const form=$(formId), cancel=document.createElement("button");
    cancel.type="button"; cancel.className="secondary"; cancel.textContent="Cancel Edit"; cancel.hidden=true;
    cancel.dataset.cancelMasterEdit=kind; form.querySelector('button[type="submit"]').insertAdjacentElement("afterend",cancel);
    cancel.addEventListener("click",()=>{
      if(kind==="party") editingPartyId=null; else {editingProductId=null;$("productStock").disabled=false;}
      form.reset();
      if(kind==="party") $("partyOpening").value="0";
      else {$("productUnit").value="Pcs";$("productGst").value="0";$("productPurchase").value="0";$("productSale").value="0";$("productStock").value="0";$("productReorderLevel").value="5";}
      form.querySelector('button[type="submit"]').textContent=kind==="party"?"+ Party Save करें":"+ Product Save करें";
      cancel.hidden=true; setMessage(kind==="party"?"partyMessage":"productMessage","Edit रद्द कर दिया गया।");
    });
  }
  $("partyForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!currentUser) return;
    if (!hasPermission("parties")) return setMessage("partyMessage", "आपको Party जोड़ने की अनुमति नहीं है।", true);
    setMessage("partyMessage", "Saving…");
    const payload = { owner_id: businessOwnerId, name: $("partyName").value.trim(), party_type: $("partyType").value,
      phone: $("partyPhone").value.trim() || null, gstin: $("partyGstin").value.trim().toUpperCase() || null,
      address: $("partyAddress").value.trim() || null, opening_balance: Number($("partyOpening").value || 0) };
    const result = editingPartyId
      ? await client.from("parties").update(payload).eq("id", editingPartyId).eq("owner_id", businessOwnerId)
      : await client.from("parties").insert(payload);
    if (result.error) return setMessage("partyMessage", result.error.message, true);
    const changed = Boolean(editingPartyId); editingPartyId = null;
    $("partyForm").reset(); $("partyOpening").value = "0";
    $("partyForm").querySelector('[data-cancel-master-edit="party"]').hidden = true;
    $("partyForm").querySelector('button[type="submit"]').textContent = "+ Party Save करें";
    setMessage("partyMessage", changed ? "Party Update हो गई।" : "Party सफलतापूर्वक सेव हो गई।");
    try { await refreshMasters(); } catch (e) { setMessage("partyMessage", e.message, true); }
  });

  $("productForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!currentUser) return;
    if (!hasPermission("stock")) return setMessage("productMessage", "आपको Product जोड़ने की अनुमति नहीं है।", true);
    setMessage("productMessage", "Saving…");
    const payload = { owner_id: businessOwnerId, name: $("productName").value.trim(),
      sku: $("productSku").value.trim() || null, unit: $("productUnit").value.trim() || "Pcs",
      hsn_code: $("productHsn").value.trim() || null, gst_percent: Number($("productGst").value || 0),
      purchase_rate: Number($("productPurchase").value || 0), sale_rate: Number($("productSale").value || 0),
      reorder_level: Number($("productReorderLevel").value || 5) };
    if (!editingProductId) { payload.opening_stock = Number($("productStock").value || 0); payload.current_stock = payload.opening_stock; }
    const result = editingProductId
      ? await client.from("products").update(payload).eq("id", editingProductId).eq("owner_id", businessOwnerId)
      : await client.from("products").insert(payload);
    if (result.error) return setMessage("productMessage", result.error.message, true);
    const changed = Boolean(editingProductId); editingProductId = null;
    $("productForm").reset(); $("productUnit").value = "Pcs"; $("productGst").value = "0";
    $("productPurchase").value = "0"; $("productSale").value = "0"; $("productStock").value = "0"; $("productStock").disabled = false;
    $("productForm").querySelector('[data-cancel-master-edit="product"]').hidden = true;
    $("productForm").querySelector('button[type="submit"]').textContent = "+ Product Save करें";
    setMessage("productMessage", changed ? "Product Update हो गया। Stock quantity सुरक्षित रखी गई है।" : "Product सफलतापूर्वक सेव हो गया।");
    try { await refreshMasters(); } catch (e) { setMessage("productMessage", e.message, true); }
  });

  $("quickAddPartyToggle").addEventListener("click", () => {
    if (!hasPermission("parties")) return setMessage("quickPartyMessage", "नई Party जोड़ने के लिए Admin से Parties permission लें।", true);
    $("quickAddPartyPanel").hidden = !$("quickAddPartyPanel").hidden;
    if (!$("quickAddPartyPanel").hidden) $("quickPartyName").focus();
  });
  $("quickAddPartyCancel").addEventListener("click", () => { $("quickAddPartyPanel").hidden = true; $("quickPartyMessage").textContent = ""; });
  $("quickAddPartySave").addEventListener("click", () => saveQuickInvoiceParty().catch(error => setMessage("quickPartyMessage", error.message || "Party सेव नहीं हुई।", true)));
  $('invoiceType').addEventListener('change',()=>{loadInvoiceOptions();document.querySelectorAll('.invoice-line').forEach(row=>{const p=productsCache.find(x=>x.id===row.querySelector('.line-product').value);if(p)row.querySelector('.line-rate').value=$('invoiceType').value==='sale'?Number(p.sale_rate||0):Number(p.purchase_rate||0);});invoiceAmounts();});
  $('addInvoiceLine').addEventListener('click',addInvoiceLine);
  $('invoiceForm').addEventListener('submit',async event=>{
    event.preventDefault(); if(!currentUser)return;
    if (!hasPermission($("invoiceType").value === "sale" ? "sales" : "purchase")) return setMessage("invoiceMessage", "इस प्रकार का Invoice बनाने की अनुमति नहीं है।", true);
    const v=invoiceAmounts(), invoiceNo=$('invoiceNumber').value.trim();
    if(!invoiceNo||!$('invoiceParty').value||!v.lines.length||v.lines.some(x=>!x.productId||x.qty<=0||x.rate<0||x.gst<0||x.gst>100)||v.discount<0||v.discount>v.subtotal)
      return setMessage('invoiceMessage','कृपया Invoice, Party और हर Product की सही जानकारी भरें। Discount कुल राशि से अधिक नहीं हो सकता।',true);
    setMessage('invoiceMessage',editingInvoiceId?'Draft अपडेट हो रहा है…':'Multi-item Draft सेव हो रहा है…');
    const header={owner_id:businessOwnerId,invoice_no:invoiceNo,invoice_type:$('invoiceType').value,party_id:$('invoiceParty').value,invoice_date:$('invoiceDate').value,subtotal:v.subtotal,tax_amount:v.tax,discount:v.discount,total_amount:v.total,status:'draft',notes:'Multi-item draft entry'};
    if(editingPostedInvoiceId){
      const {data,error}=await client.rpc("update_om_posted_invoice",{p_invoice_id:editingPostedInvoiceId,p_owner_id:businessOwnerId,p_invoice_no:invoiceNo,p_party_id:$("invoiceParty").value,p_invoice_date:$("invoiceDate").value,p_discount:v.discount,p_notes:null,p_lines:v.lines.map(x=>({product_id:x.productId,quantity:x.qty,rate:x.rate,gst_percent:x.gst}))});
      if(error)return setMessage("invoiceMessage","Posted Invoice Update नहीं हुआ: "+error.message,true);
      cancelInvoiceEdit(); setMessage("invoiceMessage","Posted Invoice और उससे जुड़े Stock, GST, Ledger तथा COGS अपडेट हो गए।");
      try{await refreshAfterAccountingMutation();}catch(err){setMessage("invoiceMessage","Invoice Update हुआ, लेकिन कुछ reports refresh नहीं हुईं: "+err.message,true);} return;
    }
    if(editingInvoiceId){
      const id=editingInvoiceId;
      const {data:old,error:oldError}=await client.from('invoices').select('invoice_no,invoice_type,party_id,invoice_date,subtotal,tax_amount,discount,total_amount,notes,invoice_items(product_id,description,quantity,rate,gst_percent,amount)').eq('id',id).eq('owner_id',businessOwnerId).eq('status','draft').single();
      if(oldError)return setMessage('invoiceMessage','Draft सुरक्षित नहीं मिला: '+oldError.message,true);
      const {error:updateError}=await client.from('invoices').update(header).eq('id',id).eq('owner_id',businessOwnerId).eq('status','draft');
      if(updateError)return setMessage('invoiceMessage',updateError.message,true);
      const {error:deleteError}=await client.from('invoice_items').delete().eq('invoice_id',id).eq('owner_id',businessOwnerId);
      if(deleteError){await client.from('invoices').update({invoice_no:old.invoice_no,invoice_type:old.invoice_type,party_id:old.party_id,invoice_date:old.invoice_date,subtotal:old.subtotal,tax_amount:old.tax_amount,discount:old.discount,total_amount:old.total_amount,notes:old.notes}).eq('id',id).eq('owner_id',businessOwnerId);return setMessage('invoiceMessage','पुराने items नहीं हटे; पुराना Draft सुरक्षित रखा गया। '+deleteError.message,true);}
      const newItems=v.lines.map(x=>{const p=productsCache.find(z=>z.id===x.productId);return {owner_id:businessOwnerId,invoice_id:id,product_id:p.id,description:p.name,quantity:x.qty,rate:x.rate,gst_percent:x.gst,amount:Math.round(x.qty*x.rate*100)/100};});
      const {error:itemError}=await client.from('invoice_items').insert(newItems);
      if(itemError){
        const restore=(old.invoice_items||[]).map(x=>({...x,owner_id:businessOwnerId,invoice_id:id}));
        const restored=await client.from('invoice_items').insert(restore);
        await client.from('invoices').update({invoice_no:old.invoice_no,invoice_type:old.invoice_type,party_id:old.party_id,invoice_date:old.invoice_date,subtotal:old.subtotal,tax_amount:old.tax_amount,discount:old.discount,total_amount:old.total_amount,notes:old.notes}).eq('id',id).eq('owner_id',businessOwnerId);
        return setMessage('invoiceMessage',restored.error?'Update विफल और पुराने items restore नहीं हुए: '+restored.error.message:'Update विफल; पुराना Draft restore कर दिया गया। '+itemError.message,true);
      }
    } else {
      const {data:saved,error}=await client.from('invoices').insert(header).select('id').single();
      if(error)return setMessage('invoiceMessage',error.message,true);
      const items=v.lines.map(x=>{const p=productsCache.find(z=>z.id===x.productId);return {owner_id:businessOwnerId,invoice_id:saved.id,product_id:p.id,description:p.name,quantity:x.qty,rate:x.rate,gst_percent:x.gst,amount:Math.round(x.qty*x.rate*100)/100};});
      const {error:itemError}=await client.from('invoice_items').insert(items);
      if(itemError){await client.from('invoices').delete().eq('id',saved.id).eq('owner_id',businessOwnerId);return setMessage('invoiceMessage','Invoice items सेव नहीं हुए; Draft हटाने का प्रयास किया गया। '+itemError.message,true);}
    }
    cancelInvoiceEdit();
    await loadDraftInvoices();
    setMessage('invoiceMessage','Draft सफलतापूर्वक सेव/अपडेट हुआ। Posting से पहले जाँचें।');
  });
  $("invoiceEditCancel").addEventListener("click", cancelInvoiceEdit);
  ["salesRegisterRows", "purchaseRegisterRows"].forEach(registerId => $(registerId).addEventListener("click", async event => {
    const deleteDraftButton = event.target.closest("[data-delete-draft-invoice]");
    if (deleteDraftButton) {
      const permission = deleteDraftButton.dataset.invoiceType === "sale" ? "sales" : "purchase";
      if (!hasPermission(permission)) return alert("इस Draft को हटाने की अनुमति नहीं है।");
      if (!confirm("इस Draft Invoice को स्थायी रूप से हटाएँ? केवल Draft हटेगा; Posted Invoice सुरक्षित रहेंगे।")) return;
      deleteDraftButton.disabled = true;
      const { error } = await client.rpc("delete_om_draft_invoice", {
        p_invoice_id: deleteDraftButton.dataset.deleteDraftInvoice,
        p_owner_id: businessOwnerId
      });
      if (error) { deleteDraftButton.disabled = false; return alert("Draft Delete नहीं हुआ: " + error.message); }
      try { await refreshAfterAccountingMutation(); alert("Draft Invoice हटा दिया गया।"); }
      catch (refreshError) { alert("Draft हट गया, लेकिन सूची Refresh नहीं हुई: " + refreshError.message); }
      return;
    }
    const postButton = event.target.closest("[data-post-invoice]");
    const printButton = event.target.closest("[data-print-invoice]");
    const shareButton = event.target.closest("[data-share-invoice]");
    if (postButton) await postInvoice(postButton.dataset.postInvoice, postButton);
    if (printButton) await printInvoice(printButton.dataset.printInvoice);
    if (shareButton) await shareInvoiceWhatsApp(shareButton.dataset.shareInvoice);
  }));
  $("outstandingRows").addEventListener("click", async event => {
    const reminderButton = event.target.closest("[data-remind-party]");
    if (reminderButton) await sharePaymentReminder(reminderButton.dataset.remindParty);
  });

  $("transactionType").addEventListener("change",()=>{const t=$("transactionType").value;const ps=partiesCache.filter(p=>t==="receipt"?["customer","both"].includes(p.party_type):["supplier","both"].includes(p.party_type));$("transactionParty").innerHTML='<option value="">Party चुनें</option>'+ps.map(p=>`<option value="${p.id}">${escapeHtml(p.name)}</option>`).join("");});
  const transactionCancel=document.createElement("button");transactionCancel.type="button";transactionCancel.className="secondary";transactionCancel.textContent="Cancel Edit";transactionCancel.hidden=true;
  $("transactionForm").querySelector('button[type="submit"]').insertAdjacentElement("afterend",transactionCancel);
  function cancelTransactionEdit(){editingTransactionId=null;$("transactionForm").reset();$("transactionDate").value=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);$("transactionType").dispatchEvent(new Event("change"));transactionCancel.hidden=true;$("transactionForm").querySelector('button[type="submit"]').textContent="+ Save Payment / Receipt";}
  async function editTransaction(id){const {data,error}=await client.from("transactions").select("id,party_id,transaction_type,transaction_date,amount,payment_mode,reference_no,notes").eq("id",id).eq("owner_id",businessOwnerId).single();if(error)return setMessage("transactionMessage","Entry नहीं खुली: "+error.message,true);if(!hasPermission(data.transaction_type==="receipt"?"sales":"purchase"))return setMessage("transactionMessage","Edit की अनुमति नहीं है।",true);editingTransactionId=data.id;$("transactionType").value=data.transaction_type;$("transactionType").dispatchEvent(new Event("change"));$("transactionParty").value=data.party_id||"";$("transactionDate").value=data.transaction_date||"";$("transactionAmount").value=Number(data.amount||0);$("paymentMode").value=data.payment_mode||"Cash";$("transactionReference").value=data.reference_no||"";$("transactionNotes").value=data.notes||"";transactionCancel.hidden=false;$("transactionForm").querySelector('button[type="submit"]').textContent="Update Payment / Receipt";$("transactionForm").scrollIntoView({behavior:"smooth",block:"center"});setMessage("transactionMessage","Entry Edit mode में है। बदलाव करके Update दबाएँ।");}
  transactionCancel.addEventListener("click",cancelTransactionEdit);
  $("transactionRows").addEventListener("click",e=>{const b=e.target.closest("[data-edit-transaction]");if(b)editTransaction(b.dataset.editTransaction).catch(err=>setMessage("transactionMessage",err.message,true));});
  $("transactionForm").addEventListener("submit",async e=>{e.preventDefault();const type=$("transactionType").value;if(!hasPermission(type==="receipt"?"sales":"purchase"))return setMessage("transactionMessage","इस लेन-देन की अनुमति नहीं है।",true);const amount=Number($("transactionAmount").value||0),party=$("transactionParty").value;if(!party||amount<=0)return setMessage("transactionMessage","Party चुनें और राशि 0 से अधिक रखें।",true);const f={p_party_id:party,p_transaction_type:type,p_transaction_date:$("transactionDate").value,p_amount:amount,p_payment_mode:$("paymentMode").value,p_reference_no:$("transactionReference").value.trim()||null,p_notes:$("transactionNotes").value.trim()||null};setMessage("transactionMessage",editingTransactionId?"Entry Update हो रही है…":"सेव हो रहा है…");const result=editingTransactionId?await client.rpc("update_om_transaction",{p_transaction_id:editingTransactionId,p_owner_id:businessOwnerId,...f}):await client.from("transactions").insert({owner_id:businessOwnerId,party_id:party,transaction_type:type,transaction_date:f.p_transaction_date,amount,payment_mode:f.p_payment_mode,reference_no:f.p_reference_no,notes:f.p_notes});if(result.error)return setMessage("transactionMessage",result.error.message,true);const changed=Boolean(editingTransactionId);cancelTransactionEdit();setMessage("transactionMessage",changed?"Payment / Receipt Update हो गया।":"Payment / Receipt सेव हो गया।");try{await refreshAfterAccountingMutation();}catch(err){setMessage("transactionMessage","Entry सेव हुई, लेकिन कुछ रिपोर्ट Refresh नहीं हुईं: "+err.message,true);}});
  $("accountingVoucherRows").addEventListener("click",async e=>{const tx=e.target.closest("[data-edit-transaction]");if(tx){editTransaction(tx.dataset.editTransaction).catch(err=>setMessage("transactionMessage",err.message,true));return;}const b=e.target.closest("[data-edit-manual-voucher]");if(!b)return;if(!hasPermission("vouchers"))return setMessage("accountingVoucherMessage","Voucher edit करने की अनुमति नहीं है।",true);const {data:v,error}=await client.from("accounting_vouchers").select("id,voucher_no,voucher_type,voucher_date,narration,accounting_voucher_lines(account_id,debit,credit,memo)").eq("id",b.dataset.editManualVoucher).eq("owner_id",businessOwnerId).single();if(error)return setMessage("accountingVoucherMessage","Voucher नहीं खुला: "+error.message,true);editingAccountingVoucherId=v.id;$("accountingVoucherNo").value=v.voucher_no;$("accountingVoucherType").value=v.voucher_type;$("accountingVoucherDate").value=v.voucher_date;$("accountingVoucherNarration").value=v.narration||"";$("accountingVoucherLines").innerHTML="";(v.accounting_voucher_lines||[]).forEach(line=>{addAccountingVoucherLine();const row=$("accountingVoucherLines").lastElementChild;row.querySelector(".accounting-voucher-account").value=line.account_id;row.querySelector(".accounting-voucher-debit").value=Number(line.debit||0);row.querySelector(".accounting-voucher-credit").value=Number(line.credit||0);row.querySelector(".accounting-voucher-memo").value=line.memo||"";});if((v.accounting_voucher_lines||[]).length<2){addAccountingVoucherLine();addAccountingVoucherLine();}$("accountingVoucherForm").querySelector('button[type="submit"]').textContent="Update Posted Voucher";$("accountingVoucherForm").querySelector('[data-cancel-voucher-edit]').hidden=false;updateAccountingVoucherTotals();$("accountingVoucherForm").scrollIntoView({behavior:"smooth",block:"center"});setMessage("accountingVoucherMessage","Posted Voucher Edit mode में है। Balanced entry Update करें।");});
  const voucherCancel=document.createElement("button");voucherCancel.type="button";voucherCancel.className="secondary";voucherCancel.textContent="Cancel Edit";voucherCancel.hidden=true;voucherCancel.dataset.cancelVoucherEdit="true";$("accountingVoucherForm").querySelector('button[type="submit"]').insertAdjacentElement("afterend",voucherCancel);voucherCancel.addEventListener("click",()=>{editingAccountingVoucherId=null;$("accountingVoucherForm").reset();$("accountingVoucherDate").value=new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);$("accountingVoucherLines").innerHTML="";addAccountingVoucherLine();addAccountingVoucherLine();$("accountingVoucherForm").querySelector('button[type="submit"]').textContent="Save & Post Voucher";voucherCancel.hidden=true;updateAccountingVoucherTotals();});

  $("accountLedgerForm").addEventListener("submit", saveAccountingLedger);
  $("accountLedgerSearch")?.addEventListener("input", renderAccountingLedgers);
  $("accountingVoucherForm").addEventListener("submit", saveAccountingVoucher);
  document.querySelectorAll("[data-accounting-voucher-preset]").forEach(button => {
    button.addEventListener("click", () => applyAccountingVoucherPreset(button.dataset.accountingVoucherPreset));
  });
  $("addAccountingVoucherLine").addEventListener("click", addAccountingVoucherLine);
  $("refreshAccountingVouchers").addEventListener("click", () => loadAccountingVouchers().catch(e => setMessage("accountingVoucherMessage", e.message, true)));
  $("backupNowButton").addEventListener("click",()=>runBusinessBackup({download:true}).catch(e=>setMessage("backupMessage",e.message,true)));
  $("backupRestoreFile").addEventListener("change",e=>restoreBusinessBackup(e.target.files?.[0]).catch(err=>setMessage("backupMessage","Restore विफल: "+err.message,true)).finally(()=>{e.target.value="";}));
  $("backupHistoryRefresh").addEventListener("click",()=>loadBackupHistory().catch(e=>setMessage("backupMessage",e.message,true)));
  $("backupHistory").addEventListener("click",async e=>{const b=e.target.closest("[data-cloud-backup]");if(!b)return;const {data,error}=await client.storage.from(BACKUP_BUCKET).download(businessOwnerId+"/"+b.dataset.cloudBackup);if(error)return setMessage("backupMessage","Download नहीं हुआ: "+error.message,true);const u=URL.createObjectURL(data),a=document.createElement("a");a.href=u;a.download=b.dataset.cloudBackup;a.click();URL.revokeObjectURL(u);});
  $("downloadGstr2bTemplate").addEventListener("click",downloadGstr2bTemplate);
  $("gstr2bUpload").addEventListener("change",e=>importGstr2bCsv(e.target.files?.[0]).catch(err=>setMessage("gstr2bMessage","GSTR-2B CSV import नहीं हुआ: "+err.message,true)));
  $("exportGstr2bReconciliation").addEventListener("click",exportGstr2bReconciliationCsv);
  $("buildGstReturns").addEventListener("click",()=>buildGstReturnSummary().catch(e=>setMessage("gstReturnMessage","GST Return डेटा लोड नहीं हुआ: "+e.message,true)));
  $("exportGstr1").addEventListener("click",exportGstr1Csv);
  $("exportGstr3b").addEventListener("click",exportGstr3bCsv);
  $("runDayBook").addEventListener("click", () => loadDayBook().catch(e => setMessage("businessMessage", "Day Book: " + e.message, true)));
  $("refreshFinancialReport").addEventListener("click", () => loadFinancialOverview().catch(e => setMessage("financialReportMessage", e.message, true)));
  $("refreshAccountingReports").addEventListener("click", () => loadAccountingReports().catch(e => setMessage("accountingReportsMessage", "Migration लागू करें या जाँचें: "+e.message, true)));
  $("dayBookExport").addEventListener("click", () => { if (window.omDayBookExport) window.omDayBookExport(); else loadDayBook().then(() => window.omDayBookExport?.()).catch(e => alert(e.message)); });
  $("ledgerParty").addEventListener("change",()=>loadPartyLedger().catch(e=>setMessage("ledgerMessage",e.message,true)));
  $("ledgerExport").addEventListener("click",()=>{if(window.omLedgerExport)window.omLedgerExport();});
  $("ledgerPrint").addEventListener("click",()=>window.print());
  $("partySearch").addEventListener("input", renderParties);
  $("productSearch").addEventListener("input", renderProducts);
  $("stockAdjustmentDate").value = new Date().toISOString().slice(0,10);
  $("stockAdjustmentForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!currentUser) return;
    if (!hasPermission("stock")) return setMessage("stockAdjustmentMessage", "आपको Stock Adjustment की अनुमति नहीं है।", true);
    const productId=$("stockAdjustmentProduct").value, product=productsCache.find(p=>p.id===productId);
    const quantity=Number($("stockAdjustmentQuantity").value), type=$("stockAdjustmentType").value;
    const reason=$("stockAdjustmentReason").value.trim(), date=$("stockAdjustmentDate").value;
    if (!product || !Number.isFinite(quantity) || quantity<=0 || !date || reason.length<3) return setMessage("stockAdjustmentMessage","Product, valid quantity, date और reason भरें।",true);
    const current=Number(product.current_stock ?? product.opening_stock ?? 0);
    if(type==="decrease" && quantity>current) return setMessage("stockAdjustmentMessage","इतना stock उपलब्ध नहीं है। Current stock: "+current,true);
    if(!confirm(product.name+" का stock "+quantity+" "+(product.unit||"")+" "+(type==="increase"?"बढ़ेगा":"घटेगा")+"। Reason: "+reason+"। Post करें?")) return;
    const button=$("stockAdjustmentForm").querySelector('button[type="submit"]'); button.disabled=true;
    setMessage("stockAdjustmentMessage","Stock Adjustment save हो रहा है…");
    try {
      const {data,error}=await client.rpc("create_om_stock_adjustment",{p_owner_id:businessOwnerId,p_product_id:productId,p_adjustment_type:type,p_quantity:quantity,p_reason:reason,p_adjustment_date:date});
      if(error) throw error;
      $("stockAdjustmentForm").reset(); $("stockAdjustmentDate").value=new Date().toISOString().slice(0,10);
      setMessage("stockAdjustmentMessage","Stock Adjustment Post हो गया। नया stock: "+Number(data?.current_stock ?? current+(type==="increase"?quantity:-quantity)).toLocaleString("en-IN")+" "+(product.unit||""));
      await loadProducts();
    } catch(error) { setMessage("stockAdjustmentMessage","Stock Adjustment नहीं हुआ: "+error.message,true); }
    finally { button.disabled=false; }
  });
  $("stockAdjustmentProduct").addEventListener("change",()=>{
    const p=productsCache.find(x=>x.id===$("stockAdjustmentProduct").value);
    $("stockAdjustmentCurrent").textContent=p?"Current Stock: "+Number(p.current_stock ?? p.opening_stock ?? 0).toLocaleString("en-IN")+" "+(p.unit||""):"Product चुनें — current stock यहाँ दिखेगा।";
  });
  $("stockRegisterSearch")?.addEventListener("input", () => renderStockRegister());
  $("stockRegisterRows")?.addEventListener("click", event => {
    const button=event.target.closest("[data-edit-product]");
    if(!button||!hasPermission("stock"))return;
    const p=productsCache.find(item=>item.id===button.dataset.editProduct);
    if(!p)return;
    editingProductId=p.id;
    $("productName").value=p.name||"";$("productSku").value=p.sku||"";$("productUnit").value=p.unit||"Pcs";
    $("productHsn").value=p.hsn_code||"";$("productGst").value=Number(p.gst_percent||0);
    $("productPurchase").value=Number(p.purchase_rate||0);$("productSale").value=Number(p.sale_rate||0);
    $("productStock").value=Number(p.current_stock??p.opening_stock??0);$("productStock").disabled=true;
    $("productReorderLevel").value=Number(p.reorder_level??5);
    $("productForm").querySelector('button[type="submit"]').textContent="Update Product";
    $("productForm").querySelector('[data-cancel-master-edit="product"]').hidden=false;
    setMessage("productMessage","Product Edit mode में है। Stock quantity को सुरक्षित रखने के लिए यहाँ नहीं बदला जा सकता।");
    showPage("masters");$("productForm").scrollIntoView({behavior:"smooth",block:"center"});
  });
  $("stockHistoryRefresh").addEventListener("click", () => loadStockMovementHistory());
  $("stockHistoryProduct").addEventListener("change", () => loadStockMovementHistory());
  $("stockHistoryFrom").addEventListener("change", () => loadStockMovementHistory());
  $("stockHistoryTo").addEventListener("change", () => loadStockMovementHistory());
  $("partyRows").addEventListener("click", async (event) => {
    const edit=event.target.closest("[data-edit-party]");
    if(edit){if(!hasPermission("parties"))return;const p=partiesCache.find(x=>x.id===edit.dataset.editParty);if(!p)return;
      editingPartyId=p.id;$("partyName").value=p.name||"";$("partyType").value=p.party_type||"customer";$("partyPhone").value=p.phone||"";
      $("partyGstin").value=p.gstin||"";$("partyAddress").value=p.address||"";$("partyOpening").value=Number(p.opening_balance||0);
      $("partyForm").querySelector('button[type="submit"]').textContent="Update Party";$("partyForm").querySelector('[data-cancel-master-edit="party"]').hidden=false;
      setMessage("partyMessage","Party Edit mode में है। बदलाव करके Update Party दबाएँ।");$("partyForm").scrollIntoView({behavior:"smooth",block:"center"});return;}
    const button = event.target.closest("[data-delete-party]");
    if (!button) return;
    if (!hasPermission("parties")) return setMessage("partyListMessage", "आपको Party हटाने की अनुमति नहीं है।", true);
    if (!confirm("इस Party को हटाएँ?")) return;
    const { error } = await client.from("parties").delete().eq("id", button.dataset.deleteParty).eq("owner_id", businessOwnerId);
    if (error) return setMessage("partyListMessage", error.message, true);
    try { await refreshMasters(); } catch (e) { setMessage("partyListMessage", e.message, true); }
  });
  $("productRows").addEventListener("click", async (event) => {
    const edit=event.target.closest("[data-edit-product]");
    if(edit){if(!hasPermission("stock"))return;const p=productsCache.find(x=>x.id===edit.dataset.editProduct);if(!p)return;
      editingProductId=p.id;$("productName").value=p.name||"";$("productSku").value=p.sku||"";$("productUnit").value=p.unit||"Pcs";
      $("productHsn").value=p.hsn_code||"";$("productGst").value=Number(p.gst_percent||0);$("productPurchase").value=Number(p.purchase_rate||0);
      $("productSale").value=Number(p.sale_rate||0);$("productStock").value=Number(p.current_stock??p.opening_stock??0);$("productStock").disabled=true;
      $("productReorderLevel").value=Number(p.reorder_level??5);$("productForm").querySelector('button[type="submit"]').textContent="Update Product";
      $("productForm").querySelector('[data-cancel-master-edit="product"]').hidden=false;
      setMessage("productMessage","Product Edit mode में है। Stock quantity को सुरक्षित रखने के लिए यहाँ नहीं बदला जा सकता।");
      $("productForm").scrollIntoView({behavior:"smooth",block:"center"});return;}
    const button = event.target.closest("[data-delete-product]");
    if (!button) return;
    if (!hasPermission("stock")) return setMessage("productMessage", "आपको Product हटाने की अनुमति नहीं है।", true);
    if (!confirm("इस Product को हटाएँ?")) return;
    const { error } = await client.from("products").delete().eq("id", button.dataset.deleteProduct).eq("owner_id", businessOwnerId);
    if (error) return setMessage("productMessage", error.message, true);
    try { await refreshMasters(); } catch (e) { setMessage("productMessage", e.message, true); }
  });

  // D → A → L opens Sales Register; D → A → P opens Purchase Register.
  let registerShortcutSequence = "";

  // Tally-style keyboard navigation. Never steal keys while the user is typing.
  document.addEventListener("keydown", (event) => {
    if ($("appView").classList.contains("hidden")) return;
    const target = event.target;
    const typing = target instanceof HTMLElement &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if (typing && !((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") && !(event.altKey && event.key.toLowerCase() === "g")) return;

    const key = event.key.toLowerCase();
    const can = (permission) => currentRole === "admin" || currentPermissions[permission] === true;
    const go = (sectionId, focusId) => {
      showPage(sectionId);
      if (focusId && $(focusId) && !$(focusId).disabled && !$(focusId).hidden) {
        window.setTimeout(() => $(focusId).focus({ preventScroll: true }), 180);
      }
    };
    const chooseInvoice = (type) => {
      const permission = type === "sale" ? "sales" : "purchase";
      if (!can(permission)) return;
      $("invoiceType").value = type;
      $("invoiceType").dispatchEvent(new Event("change"));
      go("billing", "invoiceNumber");
    };
    const chooseTransaction = (type) => {
      const permission = type === "receipt" ? "sales" : "purchase";
      if (!can(permission)) return;
      $("transactionType").value = type;
      $("transactionType").dispatchEvent(new Event("change"));
      go("accounts", "transactionAmount");
    };

    if (event.key === "Escape") {
      const openDialog = document.querySelector("#appView dialog[open]");
      if (openDialog) return; // Let the browser close the active dialog first.
      event.preventDefault(); go("gateway"); return;
    }
    if ((event.ctrlKey || event.metaKey) && key === "s") {
      event.preventDefault();
      const activeForm = target instanceof HTMLElement ? target.closest("form") : null;
      if (activeForm && !activeForm.hidden) activeForm.requestSubmit();
      else if (can("sales") || can("purchase")) go("billing", "invoiceNumber");
      return;
    }
    if (event.altKey && key === "g") {
      event.preventDefault();
      const launcher = $("goToDialog");
      if (launcher && !launcher.open) { launcher.showModal(); $("goToSearch")?.focus(); }
      return;
    }
    if (event.altKey && key === "l") {
      if (!can("reports")) return;
      event.preventDefault(); go("ledger", "ledgerParty"); return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (key === "d") {
      registerShortcutSequence = "d";
    } else if (registerShortcutSequence === "d" && key === "a") {
      registerShortcutSequence = "da";
      return;
    } else if (registerShortcutSequence === "da" && key === "l") {
      registerShortcutSequence = "";
      event.preventDefault(); go("salesRegister"); return;
    } else if (registerShortcutSequence === "da" && key === "p") {
      registerShortcutSequence = "";
      event.preventDefault(); go("purchaseRegister"); return;
    } else if (registerShortcutSequence === "da" && key === "s") {
      registerShortcutSequence = "";
      if (can("stock") || can("sales") || can("purchase")) { event.preventDefault(); go("stockRegister"); return; }
    } else {
      registerShortcutSequence = "";
    }

    switch (key) {
      case "f1": event.preventDefault(); $("shortcutHelpDialog")?.showModal(); break;
      case "f2": event.preventDefault(); go("billing", "invoiceDate"); break;
      case "f3": event.preventDefault(); go("dashboardPage", "businessName"); break;
      case "f7": if (can("vouchers")) { event.preventDefault(); go("voucherBook", "accountingVoucherNo"); } break;
      case "f8": event.preventDefault(); chooseInvoice("sale"); break;
      case "f9": event.preventDefault(); chooseInvoice("purchase"); break;
      case "f5": if (can("vouchers")) { event.preventDefault(); $("accountingVoucherType").value="payment"; go("voucherBook", "accountingVoucherNo"); } break;
      case "f6": if (can("vouchers")) { event.preventDefault(); $("accountingVoucherType").value="receipt"; go("voucherBook", "accountingVoucherNo"); } break;
      case "f4":
        event.preventDefault();
        go("masters", can("parties") ? "partyName" : (can("stock") ? "productName" : null));
        break;
      case "f10":
        if (can("stock")) { event.preventDefault(); go("masters", "productName"); }
        break;
      case "d": if (can("reports")) { event.preventDefault(); go("daybook", "reportFrom"); } break;
      case "b": if (can("reports")) { event.preventDefault(); go("reports", "refreshFinancialReport"); } break;
      case "r": if (can("reports")) { event.preventDefault(); go("accountingReports", "refreshAccountingReports"); } break;
    }
  });

  // Tally-style page navigation: show one module at a time.
  function showPage(id, updateHash = true) {
    const allowed = {
      gateway: true, dashboardPage: true,
      employeeManagement: currentRole === "admin" && currentUser?.id === businessOwnerId,
      payroll: currentRole === "admin" && currentUser?.id === businessOwnerId,
      masters: hasPermission("parties") || hasPermission("stock") || hasPermission("sales") || hasPermission("purchase"),
      billing: hasPermission("sales") || hasPermission("purchase"),
      salesRegister: hasPermission("sales"),
      purchaseRegister: hasPermission("purchase"),
      stockRegister: hasPermission("stock") || hasPermission("sales") || hasPermission("purchase"),
      accounts: hasPermission("sales") || hasPermission("purchase"),
      voucherBook: hasPermission("vouchers"),
      ledger: hasPermission("reports") && (hasPermission("parties") || hasPermission("sales") || hasPermission("purchase")),
      daybook: hasPermission("reports") && (hasPermission("sales") || hasPermission("purchase")),
      reports: hasPermission("reports") && (hasPermission("sales") || hasPermission("purchase")),
      accountingReports: hasPermission("reports"), gstReturns: hasPermission("reports"), gstTools: true, backup: currentRole === "admin" && currentUser?.id === businessOwnerId
    };
    if (!$(id) || allowed[id] === false) id = "gateway";
    const target = $(id);
    if (!target) return;
    document.querySelectorAll("#appView > section").forEach(section => {
      section.classList.add("page-screen");
      section.classList.toggle("is-active", section.id === id);
    });
    document.querySelectorAll(".tally-menu a").forEach(link => {
      const active = link.getAttribute("href") === "#" + id;
      link.classList.toggle("active", active);
      if (active) link.setAttribute("aria-current","page");
      else link.removeAttribute("aria-current");
    });
    if (updateHash && location.hash !== "#" + id) history.pushState({ omPage: id },"","#"+id);
    $("appView").classList.add("page-mode");
    $("appView").classList.toggle("gateway-mode", id === "gateway");
    target.scrollTop = 0;
    if (id === "accountingReports" && currentUser) {
      loadAccountingReports().catch(e => setMessage("accountingReportsMessage", "Accounting Reports could not be loaded: " + (e.message || "Database error"), true));
    }
  }
  // Keep browser/Android Back and Forward in sync with Tally-style page navigation.
  window.addEventListener("popstate", () => {
    const id = location.hash.slice(1);
    if (id && $(id)) showPage(id, false);
    else showPage("gateway", false);
  });
  document.addEventListener("click", event => {
    const link = event.target.closest('a[href^="#"]');
    if (!link || !document.querySelector("#appView "+link.getAttribute("href"))) return;
    const id = link.getAttribute("href").slice(1);
    if (["ledger","daybook","reports","accountingReports","gstReturns"].includes(id) &&
        !(currentRole === "admin" || currentPermissions.reports === true)) return;
    if (id === "voucherBook" && !hasPermission("vouchers")) return;
    event.preventDefault();
    showPage(id);
    const focusTarget = link.dataset.focusTarget;
    if (focusTarget && $(focusTarget) && !$(focusTarget).disabled && !$(focusTarget).hidden) {
      window.setTimeout(() => $(focusTarget).focus({ preventScroll: true }), 180);
    }
    const dashboardAction = link.dataset.dashboardAction;
    if (dashboardAction === "sale" || dashboardAction === "purchase") {
      const invoiceType = $("invoiceType");
      if (invoiceType) {
        invoiceType.value = dashboardAction;
        invoiceType.dispatchEvent(new Event("change"));
      }
    }
  });
  window.addEventListener("hashchange", () => {
    const id = location.hash.slice(1);
    if (id && $(id)) showPage(id,false);
  });

  // Standalone GST calculator: no accounting records are created or changed.
  const gstQuickInputs = ["gstQuickAmount","gstQuickRate","gstQuickMode","gstQuickPlace"];
  function updateQuickGst() {
    const amount = Math.max(0, Number($("gstQuickAmount").value) || 0);
    const rate = Math.max(0, Number($("gstQuickRate").value) || 0);
    const inclusive = $("gstQuickMode").value === "inclusive";
    const taxable = inclusive ? (rate ? amount / (1 + rate / 100) : amount) : amount;
    const tax = inclusive ? amount - taxable : taxable * rate / 100;
    const roundedTaxable = Math.round((taxable + Number.EPSILON) * 100) / 100;
    const roundedTax = Math.round((tax + Number.EPSILON) * 100) / 100;
    const intra = $("gstQuickPlace").value === "intra";
    const cgst = intra ? Math.round((roundedTax / 2 + Number.EPSILON) * 100) / 100 : 0;
    const sgst = intra ? Math.round((roundedTax - cgst + Number.EPSILON) * 100) / 100 : 0;
    const igst = intra ? 0 : roundedTax;
    const total = inclusive ? Math.round((amount + Number.EPSILON) * 100) / 100 : Math.round((roundedTaxable + roundedTax + Number.EPSILON) * 100) / 100;
    const money = n => "₹" + n.toLocaleString("en-IN",{minimumFractionDigits:2,maximumFractionDigits:2});
    $("gstQuickTaxable").textContent=money(roundedTaxable);
    $("gstQuickCgst").textContent=money(cgst);
    $("gstQuickSgst").textContent=money(sgst);
    $("gstQuickIgst").textContent=money(igst);
    $("gstQuickTax").textContent=money(roundedTax);
    $("gstQuickTotal").textContent=money(total);
  }
  gstQuickInputs.forEach(id => $(id)?.addEventListener("input",updateQuickGst));
  gstQuickInputs.forEach(id => $(id)?.addEventListener("change",updateQuickGst));
  updateQuickGst();


  document.querySelector("[data-close-shortcuts]")?.addEventListener("click",()=>$("shortcutHelpDialog")?.close());

  // Tally-style Go To launcher: only show modules available to the signed-in role.
  const goToDialog = $("goToDialog");
  const goToSearch = $("goToSearch");
  const goToResults = $("goToResults");
  const GO_TO_PAGES = [
    ["Gateway","gateway","Home • Main menu"],
    ["Dashboard","dashboardPage","Business overview • Stock counts"],
    ["Masters","masters","Parties • Products • Stock"],
    ["Sales / Purchase","billing","Invoices • Sales Register • Purchase Register"],
    ["Sales Register","salesRegister","All Sales Bills • Open / Edit / Print"],
    ["Purchase Register","purchaseRegister","All Purchase Bills • Open / Edit / Print"],
    ["Stock Register","stockRegister","Item-wise opening, purchase, sales and closing stock"],
    ["A/C Vouchers","voucherBook","Journal • Contra • Payment • Receipt"],
    ["Banking","accounts","Payments • Receipts • Outstanding"],
    ["Ledgers","ledger","Party ledger • Balances"],
    ["Day Book","daybook","Daily entries • Export"],
    ["Overview","reports","Financial overview"],
    ["A/C Reports","accountingReports","Trial Balance • Profit & Loss • Balance Sheet"],
    ["GST Returns","gstReturns","GSTR-1 • GSTR-3B • GSTR-2B"],
    ["GST Tools","gstTools","GST calculator"],
    ["Data Backup","backups","Owner backup • Restore"],
    ["Salary & Payroll","payroll","Employee salary • Monthly register • Payslips"],
    ["Employees","employeeManagement","Staff • Permissions"]
  ];
  function renderGoToResults(){
    if(!goToResults)return;
    const term=String(goToSearch?.value||"").trim().toLowerCase();
    const matches=GO_TO_PAGES.filter(([label,target,description])=>{
      const section=$(target);
      return section&&!section.hidden&&(!term||(label+" "+description).toLowerCase().includes(term));
    });
    goToResults.innerHTML=matches.length?matches.map(([label,target,description])=>
      '<button type="button" role="listitem" data-go-to-target="'+target+'"><span><strong>'+escapeHtml(label)+'</strong><br><small>'+escapeHtml(description)+'</small></span><small>Open →</small></button>'
    ).join(""):'<p class="hint">कोई उपलब्ध मॉड्यूल नहीं मिला।</p>';
  }
  function openGoTo(){
    if(!goToDialog||typeof goToDialog.showModal!=="function")return;
    renderGoToResults();goToDialog.showModal();goToSearch.value="";renderGoToResults();goToSearch.focus();
  }
  $("goToOpen")?.addEventListener("click",event=>{event.preventDefault();openGoTo();});
  $("goToClose")?.addEventListener("click",()=>goToDialog.close());
  goToSearch?.addEventListener("input",renderGoToResults);
  goToResults?.addEventListener("click",event=>{
    const button=event.target.closest("[data-go-to-target]");if(!button)return;
    const section=$(button.dataset.goToTarget);if(!section||section.hidden)return;
    goToDialog.close();showPage(section.id);
  });
  document.addEventListener("keydown",event=>{
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="k"){
      if($("appView").classList.contains("hidden"))return;
      event.preventDefault();if(!goToDialog.open)openGoTo();
    }
  });

  // Basic four-function calculator; avoids eval and handles divide-by-zero safely.
  const calcDisplay = $("quickCalcDisplay");
  if (calcDisplay) {
    let shown="0", stored=null, operator=null, replace=true;
    const renderCalc=()=>{calcDisplay.textContent=shown;};
    const clean=n=>{if(!Number.isFinite(n))return "Error";const v=Number(n.toPrecision(12));return String(v);};
    const calculate=(a,b,op)=>op==="+"?a+b:op==="-"?a-b:op==="*"?a*b:op==="/"? (b===0?NaN:a/b):b;
    function calcKey(key) {
      if (/^\d$/.test(key)) { shown=replace||shown==="0"||shown==="Error"?key:shown+key;replace=false; }
      else if (key===".") { if(replace||shown==="Error"){shown="0.";replace=false;}else if(!shown.includes("."))shown+="."; }
      else if (key==="clear") {shown="0";stored=null;operator=null;replace=true;}
      else if (key==="back") {shown=replace?"0":(shown.length>1?shown.slice(0,-1):"0");if(shown==="-0")shown="0";}
      else if (key==="percent") {shown=clean(Number(shown)/100);replace=true;}
      else if (["+","-","*","/"].includes(key)) {if(operator&&!replace){shown=clean(calculate(stored,Number(shown),operator));}stored=Number(shown);operator=key;replace=true;}
      else if (key==="=") {if(operator!==null&&stored!==null){shown=clean(calculate(stored,Number(shown),operator));stored=null;operator=null;replace=true;}}
      renderCalc();
    }
    document.querySelectorAll("[data-calc-key]").forEach(button=>button.addEventListener("click",()=>calcKey(button.dataset.calcKey)));
    document.addEventListener("keydown",event=>{
      if($("appView").classList.contains("hidden"))return;
      const target=event.target;
      if(target instanceof HTMLElement&&(target.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)))return;
      const key=event.key;
      if(/^\d$/.test(key)||[".","+","-","*","/","="].includes(key)){calcKey(key);event.preventDefault();}
      else if(key==="Enter"){calcKey("=");event.preventDefault();}
      else if(key==="Backspace"){calcKey("back");event.preventDefault();}
      else if(key==="Escape"){calcKey("clear");}
    });
    renderCalc();
  }

  start();
})();