<template>
  <ion-page :class="{ 'history--minimalist': isMinimalist }">
    <!-- ── Header ── -->
    <ion-header>
      <ion-toolbar>
        <ion-title>
          <div class="header-title">
            <img :src="headerLogoSrc" alt="logo" class="header-logo" />
            <span>History</span>
          </div>
        </ion-title>
        <ion-buttons slot="end">
          <ion-button
            v-if="filteredSessions.length"
            fill="clear"
            size="small"
            @click="downloadHistory"
          >
            <ion-icon :icon="downloadOutline" slot="start" />
            Export
          </ion-button>
          <bug-report-button />
        </ion-buttons>
      </ion-toolbar>

      <!-- Filter chips -->
      <ion-toolbar class="filter-toolbar">
        <div class="filter-chips">
          <ion-chip
            :color="activeFilter === 'all' ? 'primary' : 'medium'"
            @click="activeFilter = 'all'"
            class="filter-chip"
          >All ({{ mergedSessions.length }})</ion-chip>
          <ion-chip
            :color="activeFilter === 'submitted' ? 'success' : 'medium'"
            @click="activeFilter = 'submitted'"
            class="filter-chip"
          >
            <ion-icon :icon="checkmarkCircleOutline" />
            Submitted ({{ submittedCount }})
          </ion-chip>
          <ion-chip
            :color="activeFilter === 'failed' ? 'danger' : 'medium'"
            @click="activeFilter = 'failed'"
            class="filter-chip"
          >
            <ion-icon :icon="alertCircleOutline" />
            Failed ({{ failedCount }})
          </ion-chip>
          <ion-chip
            v-if="needsRetryCount > 0"
            :color="activeFilter === 'needsRetry' ? 'warning' : 'medium'"
            @click="activeFilter = 'needsRetry'"
            class="filter-chip"
          >
            <ion-icon :icon="refreshOutline" />
            Needs Retry ({{ needsRetryCount }})
          </ion-chip>
          <ion-chip
            :color="activeFilter === 'bc' ? 'tertiary' : 'medium'"
            @click="switchToBCOrders"
            class="filter-chip"
          >
            <ion-icon :icon="cloudDoneOutline" />
            Business Central
          </ion-chip>
        </div>
      </ion-toolbar>
    </ion-header>

    <!-- ── Content ── -->
    <ion-content>

      <ion-refresher slot="fixed" @ionRefresh="onPullRefresh($event)">
        <ion-refresher-content
          :pulling-icon="chevronDownCircleOutline"
          pulling-text="Pull to refresh"
          refreshing-spinner="crescent"
          refreshing-text="Refreshing…"
        />
      </ion-refresher>

      <!-- Sync failure banner — synced (cross-device) history couldn't load even after
           retrying; local sessions on this device still show below. -->
      <div v-if="firestoreError" class="sync-error-banner" @click="loadFirestoreHistory">
        <ion-icon :icon="cloudOfflineOutline" />
        <span>Couldn't load synced history. Showing this device only — tap to retry.</span>
      </div>

      <!-- Pending submissions — visible regardless of filter tab; each updates live as
           its in-flight order resolves and disappears once it's written to history
           below. Not tappable: the card already shows the full live status, and (now
           that leaving Submit mid-flight detaches it — see SubmitPage's
           onBeforeRouteLeave) there is no live review screen left to navigate back to.
           Rendered as a list (not a single card) because more than one submission can
           genuinely be in flight at once — e.g. a rep starts a second customer before
           BC responds to the first. -->
      <div v-for="entry in pendingCards" :key="entry.session.id" class="pending-card">
        <div class="pending-card-icon">
          <ion-spinner name="crescent" />
        </div>
        <div class="pending-card-body">
          <p class="pending-card-title">Order still processing&hellip;</p>
          <p class="pending-card-sub">
            {{ entry.session.customer?.displayName ?? 'No customer' }} &bull; {{ entry.session.brand.displayName }}
          </p>
          <div class="pending-card-rows">
            <span v-if="entry.session.salesOrders.length || entry.session.noSales" class="pending-row">
              <ion-spinner v-if="entry.salesStatus === 'submitting'" name="crescent" class="pending-row-spinner" />
              <ion-icon v-else-if="entry.salesStatus === 'done'" :icon="checkmarkCircleOutline" color="success" />
              <ion-icon v-else-if="entry.salesStatus === 'failed'" :icon="alertCircleOutline" color="danger" />
              <span>Sales{{ entry.salesStatus === 'done' && entry.salesSeriesNo ? `: ${entry.salesSeriesNo}` : '' }}</span>
            </span>
            <span v-if="entry.session.returnOrders.length" class="pending-row">
              <ion-spinner v-if="entry.returnsStatus === 'submitting'" name="crescent" class="pending-row-spinner" />
              <ion-icon v-else-if="entry.returnsStatus === 'done'" :icon="checkmarkCircleOutline" color="success" />
              <ion-icon v-else-if="entry.returnsStatus === 'failed'" :icon="alertCircleOutline" color="danger" />
              <span>Returns{{ entry.returnsStatus === 'done' && entry.returnsSeriesNo ? `: ${entry.returnsSeriesNo}` : '' }}</span>
            </span>
          </div>
        </div>
      </div>

      <!-- Local session history -->
      <template v-if="activeFilter !== 'bc'">
        <div v-if="!mergedSessions.length" class="empty-history">
          <ion-icon :icon="timeOutline" color="medium" />
          <p>No submitted sessions yet.<br />Completed sessions will appear here.</p>
        </div>

        <div v-else-if="!filteredSessions.length" class="empty-history">
          <ion-icon :icon="filterOutline" color="medium" />
          <p>No {{ activeFilter === 'needsRetry' ? 'sessions needing retry' : `${activeFilter} sessions` }}.</p>
        </div>

        <!-- Grouped history — Month ▸ Store ▸ Session. :key forces remount on filter
             change to replay the month stagger. Months are always expanded (they're
             just section dividers); each store row is its own expand/collapse toggle,
             collapsed by default so the default view is just "month + store". -->
        <div v-else class="history-tree" :key="activeFilter">
          <div v-for="month in groupedHistory" :key="month.key" class="month-group">
            <div class="month-header">
              <span class="month-label">{{ month.label }}</span>
              <span class="month-rule" />
              <span class="month-count">{{ month.totalCount }}</span>
            </div>

            <div
              v-for="store in month.stores"
              :key="month.key + '::' + store.store"
              class="store-group"
            >
              <button
                type="button"
                class="store-header"
                :aria-expanded="isStoreExpanded(month.key, store.store)"
                @click="toggleStore(month.key, store.store)"
              >
                <ion-icon
                  :icon="isStoreExpanded(month.key, store.store) ? removeOutline : addOutline"
                  class="store-toggle-icon"
                />
                <span class="store-name">{{ store.store }}</span>
                <span class="store-count">{{ store.sessions.length }}</span>
                <span class="store-total">{{ formatCurrency(store.total) }}</span>
              </button>

              <div class="store-sessions" :class="{ 'store-sessions--open': isStoreExpanded(month.key, store.store) }">
                <div class="store-sessions-inner">
                  <div
                    v-for="session in store.sessions"
                    :key="session.id"
                    class="entry-item"
                    role="button"
                    tabindex="0"
                    @click="openDetail(session)"
                    @keyup.enter="openDetail(session)"
                  >
                    <ion-icon
                      :icon="session.status === 'submitted' ? checkmarkCircleOutline : alertCircleOutline"
                      :color="session.status === 'submitted' ? 'success' : 'danger'"
                      class="entry-icon"
                    />
                    <div class="entry-body">
                      <div class="entry-top-row">
                        <h3 class="entry-date">{{ shortDay(session) }}</h3>
                        <span class="entry-brand">{{ session.brand.displayName }}</span>
                      </div>
                      <p class="entry-counts">
                        <span v-if="session.salesOrders.length">
                          Sales: {{ session.salesOrders.length }} lines
                          ({{ formatCurrency(sessionSalesTotal(session)) }})
                        </span>
                        <span v-if="session.salesOrders.length && session.returnOrders.length"> &bull; </span>
                        <span v-if="session.returnOrders.length">
                          Returns: {{ session.returnOrders.length }} lines
                          ({{ formatCurrency(sessionReturnTotal(session)) }})
                        </span>
                      </p>
                      <p v-if="session.salesOrderSeries || session.returnOrderSeries" class="session-series">
                        <span v-if="session.salesOrderSeries">Sales Order: {{ session.salesOrderSeries }}</span>
                        <span v-if="session.salesOrderSeries && session.returnOrderSeries"> &bull; </span>
                        <span v-if="session.returnOrderSeries">Return Order: {{ session.returnOrderSeries }}</span>
                      </p>
                      <p v-if="session.status === 'failed' && session.errorMessage" class="session-error">
                        {{ session.errorMessage }}
                      </p>
                    </div>
                    <div class="entry-end">
                      <ion-badge :color="session.status === 'submitted' ? 'success' : 'danger'" class="status-badge">
                        {{ session.status === 'submitted' ? 'Submitted' : 'Failed' }}
                      </ion-badge>
                      <span class="entry-total">{{ formatCurrency(sessionTotal(session)) }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- ── BC Orders Panel ── -->
      <div v-else class="bc-panel">
        <p class="bc-panel-intro">Your orders posted to Business Central for the selected date. Tap an order to see its line items.</p>
        <!-- Date picker -->
        <div class="bc-date-bar">
          <ion-icon :icon="calendarOutline" class="bc-date-icon" />
          <input type="date" v-model="bcDate" class="bc-date-input" />
          <ion-button size="small" fill="clear" @click="fetchBCOrders" :disabled="bcLoading">
            <ion-icon :icon="refreshOutline" slot="icon-only" />
          </ion-button>
        </div>

        <!-- Loading -->
        <div v-if="bcLoading" class="bc-loading">
          <ion-spinner name="crescent" />
          <span>Fetching from BC…</span>
        </div>

        <!-- Error -->
        <div v-else-if="bcError" class="empty-history">
          <ion-icon :icon="alertCircleOutline" color="danger" />
          <p>{{ bcError }}</p>
        </div>

        <!-- Results -->
        <template v-else>
          <!-- Sales Orders from BC -->
          <div v-if="bcSalesOrders.length" class="bc-group">
            <div class="bc-group-header">
              <ion-icon :icon="cartOutline" color="primary" />
              <span>Sales Orders</span>
              <ion-badge color="primary">{{ bcSalesOrders.length }}</ion-badge>
            </div>
            <ion-list lines="full" class="bc-list">
              <ion-item
                v-for="order in bcSalesOrders"
                :key="(order.id as string)"
                button
                :detail="false"
                @click="openBCDetail(order, 'sales')"
              >
                <ion-label>
                  <h3 class="session-customer">{{ order.sellToCustomerName ?? order.sellToCustomerNo ?? '—' }}</h3>
                  <p class="session-meta">
                    {{ order.number ?? '—' }}
                    <span v-if="order.externalDocumentNo"> &bull; {{ order.externalDocumentNo }}</span>
                  </p>
                  <p v-if="order.submittedBy" class="session-counts">{{ order.submittedBy }}</p>
                </ion-label>
                <div slot="end" class="item-end">
                  <ion-badge :color="bcStatusColor(order.status as string)" class="bc-status-badge">
                    {{ order.status ?? 'Open' }}
                  </ion-badge>
                  <ion-note v-if="order.amount != null" class="item-total">{{ formatCurrency(order.amount as number) }}</ion-note>
                </div>
              </ion-item>
            </ion-list>
          </div>

          <!-- Return Orders from BC -->
          <div v-if="bcReturnOrders.length" class="bc-group">
            <div class="bc-group-header">
              <ion-icon :icon="returnUpBackOutline" color="warning" />
              <span>Return Orders</span>
              <ion-badge color="warning">{{ bcReturnOrders.length }}</ion-badge>
            </div>
            <ion-list lines="full" class="bc-list">
              <ion-item
                v-for="order in bcReturnOrders"
                :key="(order.id as string)"
                button
                :detail="false"
                @click="openBCDetail(order, 'returns')"
              >
                <ion-label>
                  <h3 class="session-customer">{{ order.sellToCustomerName ?? order.sellToCustomerNo ?? '—' }}</h3>
                  <p class="session-meta">
                    {{ order.number ?? '—' }}
                    <span v-if="order.externalDocumentNo"> &bull; {{ order.externalDocumentNo }}</span>
                  </p>
                  <p v-if="order.submittedBy" class="session-counts">{{ order.submittedBy }}</p>
                </ion-label>
                <div slot="end" class="item-end">
                  <ion-badge :color="bcStatusColor(order.status as string)" class="bc-status-badge">
                    {{ order.status ?? 'Open' }}
                  </ion-badge>
                </div>
              </ion-item>
            </ion-list>
          </div>

          <!-- Empty -->
          <div v-if="!bcSalesOrders.length && !bcReturnOrders.length" class="empty-history">
            <ion-icon :icon="searchOutline" color="medium" />
            <p>No orders found for {{ bcDate }}.</p>
          </div>
        </template>
      </div>
    </ion-content>

    <!-- ══════════════ SESSION DETAIL MODAL ══════════════ -->
    <ion-modal
      :is-open="!!selectedSession"
      @did-dismiss="selectedSession = null"
    >
      <ion-page v-if="selectedSession">
        <ion-header>
          <ion-toolbar>
            <ion-buttons slot="start">
              <ion-button fill="clear" @click="selectedSession = null">
                <ion-icon :icon="closeOutline" slot="icon-only" />
              </ion-button>
            </ion-buttons>
            <ion-title>Session Detail</ion-title>
            <ion-buttons slot="end">
              <ion-button fill="clear" @click="downloadSingle(selectedSession)">
                <ion-icon :icon="downloadOutline" slot="icon-only" />
              </ion-button>
            </ion-buttons>
          </ion-toolbar>
        </ion-header>

        <ion-content class="detail-content">
          <!-- Customer / session info card -->
          <ion-card class="info-card">
            <ion-card-content>
              <div class="info-grid">
                <div class="info-row">
                  <span class="info-label">Customer</span>
                  <span class="info-value">{{ selectedSession.customer?.displayName ?? '—' }}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Brand</span>
                  <span class="info-value">{{ selectedSession.brand.displayName }}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">User</span>
                  <span class="info-value">{{ selectedSession.user.displayName }}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Posting Date</span>
                  <span class="info-value">{{ selectedSession.postingDate ? formatDate(selectedSession.postingDate) : '—' }}</span>
                </div>
                <div v-if="selectedSession.submittedAt" class="info-row">
                  <span class="info-label">Date Submitted</span>
                  <span class="info-value">{{ formatDateTime(selectedSession.submittedAt) }}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Status</span>
                  <ion-badge
                    :color="selectedSession.status === 'submitted' ? 'success' : 'danger'"
                    class="info-badge"
                  >
                    {{ selectedSession.status === 'submitted' ? 'Submitted' : 'Failed' }}
                  </ion-badge>
                </div>
                <div v-if="selectedSession.salesOrderSeries" class="info-row">
                  <span class="info-label">Sales Order</span>
                  <span class="info-value series-num">{{ selectedSession.salesOrderSeries }}</span>
                  <ion-button
                    v-if="selectedSession.salesOrderRecord"
                    size="small"
                    fill="clear"
                    @click="openBCDetail(selectedSession.salesOrderRecord!, 'sales')"
                  >
                    View BC Record
                  </ion-button>
                </div>
                <div v-if="selectedSession.returnOrderSeries" class="info-row">
                  <span class="info-label">Return Order</span>
                  <span class="info-value series-num">{{ selectedSession.returnOrderSeries }}</span>
                  <ion-button
                    v-if="selectedSession.returnOrderRecord"
                    size="small"
                    fill="clear"
                    @click="openBCDetail(selectedSession.returnOrderRecord!, 'returns')"
                  >
                    View BC Record
                  </ion-button>
                </div>
                <div
                  v-if="selectedSession.status === 'submitted' && missingOrderNumber(selectedSession)"
                  class="info-row"
                >
                  <span class="info-label">BC Order No.</span>
                  <ion-button
                    size="small"
                    fill="outline"
                    color="primary"
                    :disabled="fetchingOrderNo"
                    @click="fetchOrderNumber(selectedSession)"
                  >
                    <ion-spinner v-if="fetchingOrderNo" name="crescent" slot="start" />
                    <ion-icon v-else :icon="cloudDownloadOutline" slot="start" />
                    {{ fetchingOrderNo ? 'Fetching…' : 'Fetch from BC' }}
                  </ion-button>
                </div>
              </div>

              <!-- Error message for failed sessions -->
              <div v-if="selectedSession.status === 'failed'" class="error-block">
                <ion-icon :icon="alertCircleOutline" color="danger" />
                <div class="error-block-body">
                  <p v-if="selectedSession.errorMessage">{{ selectedSession.errorMessage }}</p>
                  <p v-else class="error-block-fallback">Submission failed — no details available.</p>
                  <ion-button
                    size="small"
                    fill="outline"
                    color="danger"
                    class="report-btn"
                    @click="reportSessionError(selectedSession)"
                  >
                    <ion-icon :icon="bugOutline" slot="start" />
                    Report to IT/MIS
                  </ion-button>
                </div>
              </div>
            </ion-card-content>
          </ion-card>

          <!-- Sales Orders -->
          <div v-if="selectedSession.salesOrders.length" class="section-block">
            <div class="section-header">
              <ion-icon :icon="cartOutline" color="primary" />
              <h2>Sales Orders</h2>
              <ion-badge color="primary" class="count-badge">{{ selectedSession.salesOrders.length }}</ion-badge>
            </div>
            <ion-list lines="full" class="line-list">
              <ion-item v-for="line in selectedSession.salesOrders" :key="line.id" class="line-item">
                <ion-label>
                  <h3 class="line-name">{{ line.itemName }}</h3>
                  <p class="line-meta">{{ line.itemNumber }}</p>
                  <p v-if="line.description && line.description !== line.itemName" class="line-desc">
                    {{ line.description }}
                  </p>
                  <p class="line-price-row">
                    SRP {{ formatCurrency(line.srp) }}
                    &times; {{ line.quantity }}
                    <span v-if="line.discountValue > 0">
                      &minus; {{ formatDiscount(line.discountType, line.discountValue) }}
                    </span>
                  </p>
                </ion-label>
                <ion-note slot="end" class="line-total">
                  {{ formatCurrency(line.totalAmount) }}
                </ion-note>
              </ion-item>
            </ion-list>
            <div class="subtotal-row">
              <span class="subtotal-label">Sales Subtotal</span>
              <span class="subtotal-value">{{ formatCurrency(sessionSalesTotal(selectedSession)) }}</span>
            </div>
          </div>

          <!-- Return Orders -->
          <div v-if="selectedSession.returnOrders.length" class="section-block">
            <div class="section-header">
              <ion-icon :icon="returnUpBackOutline" color="warning" />
              <h2>Return Orders</h2>
              <ion-badge color="warning" class="count-badge">{{ selectedSession.returnOrders.length }}</ion-badge>
            </div>
            <ion-list lines="full" class="line-list">
              <ion-item v-for="line in selectedSession.returnOrders" :key="line.id" class="line-item">
                <ion-label>
                  <h3 class="line-name">{{ line.itemName }}</h3>
                  <p class="line-meta">{{ line.itemNumber }}</p>
                  <p v-if="line.description && line.description !== line.itemName" class="line-desc">
                    {{ line.description }}
                  </p>
                  <p class="line-price-row">
                    SRP {{ formatCurrency(line.srp) }}
                    &times; {{ line.quantity }}
                    <span v-if="line.discountValue > 0">
                      &minus; {{ formatDiscount(line.discountType, line.discountValue) }}
                    </span>
                  </p>
                </ion-label>
                <ion-note slot="end" class="line-total">
                  {{ formatCurrency(line.totalAmount) }}
                </ion-note>
              </ion-item>
            </ion-list>
            <div class="subtotal-row">
              <span class="subtotal-label">Returns Subtotal</span>
              <span class="subtotal-value">{{ formatCurrency(sessionReturnTotal(selectedSession)) }}</span>
            </div>
          </div>

          <!-- Grand total -->
          <div class="grand-total-row">
            <span class="grand-total-label">Grand Total</span>
            <span class="grand-total-value">{{ formatCurrency(sessionTotal(selectedSession)) }}</span>
          </div>

          <!-- Retry button — shown once Business Central is confirmed to have no
               matching order, regardless of local status (covers both true failures
               and a 'submitted' record later found to be bad, e.g. a stale/corrupt
               series number). -->
          <div v-if="selectedSession.inBc === false" class="retry-wrap ion-padding">
            <ion-button
              expand="block"
              color="warning"
              @click="handleRetry(selectedSession)"
            >
              <ion-icon :icon="refreshOutline" slot="start" />
              Retry Submission
            </ion-button>
            <p class="retry-hint">Business Central has no matching order for this session — this will restore it so you can resubmit from the Submit screen.</p>
          </div>

          <!-- Ambiguous match — more than one BC order matched this customer/date.
               Never auto-resolved (see the Thread C history-mismatch bug), so this
               is routed to manual review instead of offering a retry. -->
          <div v-else-if="selectedSession.inBcStatus === 'needs_review'" class="error-block">
            <ion-icon :icon="alertCircleOutline" color="warning" />
            <div class="error-block-body">
              <p>Multiple possible matches were found in Business Central for this session. It needs manual review before resubmitting, to avoid creating a duplicate order.</p>
              <ion-button
                size="small"
                fill="outline"
                color="warning"
                class="report-btn"
                @click="reportSessionError(selectedSession)"
              >
                <ion-icon :icon="bugOutline" slot="start" />
                Report to IT/MIS
              </ion-button>
            </div>
          </div>

          <!-- Failed, but not yet validated against BC — don't offer retry until
               we know whether it actually landed. -->
          <div
            v-else-if="selectedSession.status === 'failed' && (!selectedSession.inBcStatus || selectedSession.inBcStatus === 'pending')"
            class="retry-wrap ion-padding"
          >
            <ion-button
              expand="block"
              fill="outline"
              :disabled="verifyingBc"
              @click="verifyBcStatus(selectedSession)"
            >
              <ion-spinner v-if="verifyingBc" name="crescent" slot="start" />
              <ion-icon v-else :icon="refreshOutline" slot="start" />
              {{ verifyingBc ? 'Checking with Business Central…' : 'Check Business Central' }}
            </ion-button>
            <p class="retry-hint">We're confirming whether this order actually reached Business Central before allowing a retry.</p>
          </div>
        </ion-content>
      </ion-page>
    </ion-modal>

    <!-- ══════════════ BC ORDER DETAIL MODAL ══════════════ -->
    <ion-modal
      :is-open="!!selectedBCOrder"
      @did-dismiss="selectedBCOrder = null"
    >
      <ion-page v-if="selectedBCOrder">
        <ion-header>
          <ion-toolbar>
            <ion-buttons slot="start">
              <ion-button fill="clear" @click="selectedBCOrder = null">
                <ion-icon :icon="closeOutline" slot="icon-only" />
              </ion-button>
            </ion-buttons>
            <ion-title>{{ selectedBCType === 'sales' ? 'Sales Order' : 'Return Order' }}</ion-title>
          </ion-toolbar>
        </ion-header>

        <ion-content class="detail-content">
          <!-- Header info card -->
          <ion-card class="info-card">
            <ion-card-content>
              <div class="info-grid">
                <div class="info-row">
                  <span class="info-label">{{ selectedBCType === 'sales' ? 'SO#' : 'SRO#' }}</span>
                  <span class="info-value series-num">{{ selectedBCOrder.number ?? '—' }}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Customer</span>
                  <span class="info-value">{{ selectedBCOrder.sellToCustomerName ?? selectedBCOrder.sellToCustomerNo ?? '—' }}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Posting Date</span>
                  <span class="info-value">{{ selectedBCOrder.postingDate ? formatDate(selectedBCOrder.postingDate as string) : '—' }}</span>
                </div>
                <div v-if="selectedBCOrder.externalDocumentNo" class="info-row">
                  <span class="info-label">Remarks</span>
                  <span class="info-value">{{ selectedBCOrder.externalDocumentNo }}</span>
                </div>
                <div v-if="selectedBCOrder.submittedBy" class="info-row">
                  <span class="info-label">Submitted By</span>
                  <span class="info-value">{{ selectedBCOrder.submittedBy }}</span>
                </div>
                <div class="info-row">
                  <span class="info-label">Status</span>
                  <ion-badge :color="bcStatusColor(selectedBCOrder.status as string)" class="info-badge">
                    {{ selectedBCOrder.status ?? 'Open' }}
                  </ion-badge>
                </div>
                <div v-if="selectedBCOrder.amount != null" class="info-row">
                  <span class="info-label">Total Amount</span>
                  <span class="info-value">{{ formatCurrency(selectedBCOrder.amount as number) }}</span>
                </div>
              </div>
            </ion-card-content>
          </ion-card>

          <!-- Line items -->
          <div class="section-block">
            <div class="section-header">
              <ion-icon :icon="selectedBCType === 'sales' ? cartOutline : returnUpBackOutline" :color="selectedBCType === 'sales' ? 'primary' : 'warning'" />
              <h2>Order Lines</h2>
              <ion-badge color="medium" class="count-badge">{{ bcDetailLines.length }}</ion-badge>
            </div>

            <div v-if="bcDetailLoading" class="bc-lines-loading">
              <ion-spinner name="crescent" />
              <span>Loading lines…</span>
            </div>

            <ion-list v-else-if="bcDetailLines.length" lines="full" class="line-list">
              <ion-item v-for="(line, i) in bcDetailLines" :key="i" class="line-item">
                <ion-label>
                  <h3 class="line-name">{{ line.description ?? '—' }}</h3>
                  <p class="line-meta">{{ line.number ?? '—' }}</p>
                  <p class="line-price-row">
                    SRP {{ formatCurrency((line.unitPrice as number) ?? 0) }}
                    &times; {{ line.quantity ?? 0 }}
                    <span v-if="((line.lineDiscountPercent as number) ?? 0) > 0">
                      &minus; {{ line.lineDiscountPercent }}%
                    </span>
                  </p>
                </ion-label>
                <ion-note slot="end" class="line-total">
                  {{ formatCurrency((line.lineAmount as number) ?? ((line.unitPrice as number ?? 0) * (line.quantity as number ?? 0))) }}
                </ion-note>
              </ion-item>
            </ion-list>

            <div v-else-if="!bcDetailLoading" class="bc-no-lines">
              No line details available.
            </div>
          </div>

          <!-- Grand total (from lines, if amount not on header) -->
          <div v-if="selectedBCOrder.amount == null && bcDetailLines.length" class="grand-total-row">
            <span class="grand-total-label">Total</span>
            <span class="grand-total-value">{{ formatCurrency(bcDetailLines.reduce((s, l) => s + ((l.lineAmount as number) ?? 0), 0)) }}</span>
          </div>
        </ion-content>
      </ion-page>
    </ion-modal>
  </ion-page>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import {
  IonPage,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonIcon,
  IonContent,
  IonList,
  IonItem,
  IonLabel,
  IonBadge,
  IonNote,
  IonChip,
  IonCard,
  IonCardContent,
  IonModal,
  IonRefresher,
  IonRefresherContent,
  IonSpinner,
  toastController,
} from '@ionic/vue';
import {
  timeOutline,
  downloadOutline,
  checkmarkCircleOutline,
  alertCircleOutline,
  filterOutline,
  closeOutline,
  cartOutline,
  returnUpBackOutline,
  refreshOutline,
  chevronDownCircleOutline,
  bugOutline,
  cloudDoneOutline,
  calendarOutline,
  searchOutline,
  cloudDownloadOutline,
  cloudOfflineOutline,
  addOutline,
  removeOutline,
} from 'ionicons/icons';
import { useSessionStore } from '@/stores/session.store';
import { useOrderSubmission } from '@/composables/useOrderSubmission';
import { useTheme } from '@/composables/useTheme';
import { formatCurrency, formatDate, formatDateTime, formatDiscount } from '@/utils/format';
import { useErrorReporter } from '@/composables/useErrorReporter';
import { ApiService } from '@/services/api.service';
import { StorageService } from '@/services/storage.service';
import BugReportButton from '@/components/BugReportButton.vue';
import type { ScanSession } from '@/types';

const router = useRouter();
const route = useRoute();
const sessionStore = useSessionStore();
const { theme } = useTheme();
const { openReport } = useErrorReporter();

/* ─── Pending submissions (still processing on Submit, possibly a different page) ─── */
const { pendingEntries } = useOrderSubmission();

/** Scoped to the logged-in user — on a shared device, one rep's still-processing
 *  order(s) must never appear under a different rep's session. More than one entry
 *  can be in flight at once (e.g. a rep starts a second customer before BC responds
 *  to the first), so this is a list, not a single card. */
const pendingCards = computed(() => {
  const auth = StorageService.getAuth();
  if (!auth) return [];
  return pendingEntries.value.filter((entry) => {
    const sameUser = entry.session.user.id
      ? entry.session.user.id === auth.user.id
      : entry.session.user.displayName === auth.user.displayName;
    return sameUser;
  });
});

function reportSessionError(session: ScanSession) {
  openReport({
    error: session.errorMessage ? new Error(session.errorMessage) : undefined,
    context: `Session: ${session.customer?.displayName ?? 'Unknown'} | ${session.brand.displayName} | ${formatDate(session.createdAt)}`,
  });
}
const isMinimalist = computed(() => theme.value === 'minimalist');
const headerLogoSrc = computed(() =>
  isMinimalist.value ? '/static/logo-bnw.png' : '/static/cons-logo.png',
);

/* ─── Firestore history ─── */
const firestoreSessions = ref<ScanSession[]>([]);
const firestoreLoading = ref(false);
/** Set when the synced (cross-device) history couldn't be loaded even after
 *  ApiService's internal retries — surfaced so a real failure doesn't read as
 *  "you have no history", since local-only sessions still show underneath it. */
const firestoreError = ref(false);

async function loadFirestoreHistory() {
  const auth = StorageService.getAuth();
  const company = StorageService.getCompany();
  if (!auth || !company) return;
  firestoreLoading.value = true;
  try {
    const records = await ApiService.getSessionHistory(company.code, auth.user.id, auth.user.number);
    firestoreSessions.value = records;
    firestoreError.value = false;
  } catch {
    // local history still shows — but flag that synced history may be incomplete
    firestoreError.value = true;
  } finally {
    firestoreLoading.value = false;
  }
}

onMounted(() => {
  loadFirestoreHistory();
});

/** Merge Firestore records with local sessions, deduplicated by id.
 *  Local sessions take precedence (they may be more up to date for retries).
 *  Sorted so the currently logged-in brand's sessions come first as a group (a rep
 *  usually only cares about their current brand's orders), with everything — the
 *  current brand's group and the rest — sorted newest-first within its group. Nothing
 *  is hidden; other brands still show further down the list. */
const mergedSessions = computed<ScanSession[]>(() => {
  const firestoreById = new Map(firestoreSessions.value.map((s) => [s.id, s]));
  // Local sessions win on every field except the server-computed in_bc validation —
  // that's only ever set by rgmc-bc-api, so a local-only copy would otherwise never
  // carry it and the retry gating below would never unlock.
  const localMerged = sessionStore.completedSessions.map((s) => {
    const remote = firestoreById.get(s.id);
    if (!remote) return s;
    return {
      ...s,
      inBc: remote.inBc,
      inBcStatus: remote.inBcStatus,
      salesOrderSeries: s.salesOrderSeries ?? remote.salesOrderSeries,
      returnOrderSeries: s.returnOrderSeries ?? remote.returnOrderSeries,
      salesOrderRecord: s.salesOrderRecord ?? remote.salesOrderRecord,
      returnOrderRecord: s.returnOrderRecord ?? remote.returnOrderRecord,
    };
  });
  const localIds = new Set(sessionStore.completedSessions.map((s) => s.id));
  const fromFirestore = firestoreSessions.value.filter((s) => !localIds.has(s.id));
  const currentBrand = StorageService.getAuth()?.brand?.code;
  return [...localMerged, ...fromFirestore].sort((a, b) => {
    if (currentBrand) {
      const aCurrent = a.brand.code === currentBrand;
      const bCurrent = b.brand.code === currentBrand;
      if (aCurrent !== bCurrent) return aCurrent ? -1 : 1;
    }
    return (b.submittedAt ?? b.createdAt) > (a.submittedAt ?? a.createdAt) ? 1 : -1;
  });
});

async function onPullRefresh(ev: CustomEvent) {
  sessionStore.loadFromStorage();
  await loadFirestoreHistory();
  (ev.target as HTMLIonRefresherElement).complete();
}

/* ─── Filter state ─── */
type FilterType = 'all' | 'submitted' | 'failed' | 'needsRetry' | 'bc';
// Lets the Landing page's needs-retry notice deep-link straight into this tab.
const activeFilter = ref<FilterType>(route.query.filter === 'needsRetry' ? 'needsRetry' : 'all');

const submittedCount = computed(() =>
  mergedSessions.value.filter((s) => s.status === 'submitted').length,
);
const failedCount = computed(() =>
  mergedSessions.value.filter((s) => s.status === 'failed').length,
);
const needsRetryCount = computed(() =>
  mergedSessions.value.filter((s) => s.inBc === false).length,
);

const filteredSessions = computed(() => {
  if (activeFilter.value === 'all') return mergedSessions.value;
  if (activeFilter.value === 'needsRetry') return mergedSessions.value.filter((s) => s.inBc === false);
  return mergedSessions.value.filter((s) => s.status === activeFilter.value);
});

/* ─── Grouped history: Month ▸ Store ▸ Session ─── */
interface StoreGroup {
  store: string;
  sessions: ScanSession[];
  total: number;
}
interface MonthGroup {
  key: string;
  label: string;
  stores: StoreGroup[];
  totalCount: number;
}

function sessionDateValue(session: ScanSession): string {
  return session.postingDate ?? session.submittedAt ?? session.createdAt;
}

function shortDay(session: ScanSession): string {
  return new Date(sessionDateValue(session)).toLocaleDateString('en-PH', {
    month: 'short',
    day: 'numeric',
  });
}

const groupedHistory = computed<MonthGroup[]>(() => {
  const monthMap = new Map<string, Map<string, ScanSession[]>>();
  for (const session of filteredSessions.value) {
    const d = new Date(sessionDateValue(session));
    const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const storeName = session.customer?.displayName ?? '— No customer —';
    if (!monthMap.has(monthKey)) monthMap.set(monthKey, new Map());
    const storeMap = monthMap.get(monthKey)!;
    if (!storeMap.has(storeName)) storeMap.set(storeName, []);
    storeMap.get(storeName)!.push(session);
  }

  return Array.from(monthMap.entries())
    .sort(([a], [b]) => (a < b ? 1 : -1)) // newest month first
    .map(([key, storeMap]) => {
      const [y, m] = key.split('-').map(Number);
      const label = new Date(y, m - 1, 1).toLocaleDateString('en-PH', {
        month: 'long',
        year: 'numeric',
      });
      const stores: StoreGroup[] = Array.from(storeMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([store, sessions]) => {
          const sorted = [...sessions].sort((a, b) =>
            (b.submittedAt ?? b.createdAt) > (a.submittedAt ?? a.createdAt) ? 1 : -1,
          );
          return {
            store,
            sessions: sorted,
            total: sorted.reduce((sum, s) => sum + sessionTotal(s), 0),
          };
        });
      const totalCount = stores.reduce((sum, g) => sum + g.sessions.length, 0);
      return { key, label, stores, totalCount };
    });
});

/** Which store rows are expanded, keyed by "<monthKey>::<store>". Collapsed by
 *  default so the initial view is just the month + store directory, per the
 *  requested default layout. */
const expandedStores = ref<Set<string>>(new Set());

function storeKey(monthKey: string, store: string): string {
  return `${monthKey}::${store}`;
}
function isStoreExpanded(monthKey: string, store: string): boolean {
  return expandedStores.value.has(storeKey(monthKey, store));
}
function toggleStore(monthKey: string, store: string): void {
  const key = storeKey(monthKey, store);
  const next = new Set(expandedStores.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedStores.value = next;
}

/* ─── Session helpers ─── */
function sessionSalesTotal(session: ScanSession): number {
  return session.salesOrders.reduce((s, l) => s + l.totalAmount, 0);
}
function sessionReturnTotal(session: ScanSession): number {
  return session.returnOrders.reduce((s, l) => s + l.totalAmount, 0);
}
function sessionTotal(session: ScanSession): number {
  return sessionSalesTotal(session) + sessionReturnTotal(session);
}

/* ─── Detail modal ─── */
const selectedSession = ref<ScanSession | null>(null);
const verifyingBc = ref(false);

function openDetail(session: ScanSession) {
  selectedSession.value = session;
  if (session.status === 'failed' && session.companyCode && (!session.inBcStatus || session.inBcStatus === 'pending')) {
    verifyBcStatus(session);
  }
}

/** Re-checks a failed session's inBc flag against live BC data (see the retry gating
 *  in the template below) — nothing else does this automatically: the worker-pool's
 *  bulk verify-session-history job isn't on a schedule, so a freshly-failed session
 *  would otherwise sit at inBcStatus 'pending' forever and never show a Retry button. */
async function verifyBcStatus(session: ScanSession): Promise<void> {
  if (verifyingBc.value || !session.companyCode) return;
  verifyingBc.value = true;
  try {
    const patch = await ApiService.verifySessionHistory(session.companyCode, session.id);
    const updated: ScanSession = {
      ...session,
      inBc: patch.inBc ?? session.inBc,
      inBcStatus: patch.inBcStatus ?? session.inBcStatus,
      salesOrderSeries: patch.salesOrderSeries ?? session.salesOrderSeries,
      returnOrderSeries: patch.returnOrderSeries ?? session.returnOrderSeries,
    };
    const idx = firestoreSessions.value.findIndex((s) => s.id === session.id);
    firestoreSessions.value = idx !== -1
      ? firestoreSessions.value.map((s, i) => (i === idx ? updated : s))
      : [...firestoreSessions.value, updated];
    if (selectedSession.value?.id === session.id) selectedSession.value = updated;
  } catch {
    // best-effort — stays 'pending'; the manual "Check Business Central" button below retries
  } finally {
    verifyingBc.value = false;
  }
}

/* ─── Fetch BC order number ─── */
const fetchingOrderNo = ref(false);

function missingOrderNumber(session: ScanSession): boolean {
  return (
    (session.salesOrders.length > 0 && !session.salesOrderSeries) ||
    (session.returnOrders.length > 0 && !session.returnOrderSeries)
  );
}

async function fetchOrderNumber(session: ScanSession): Promise<void> {
  if (fetchingOrderNo.value) return;
  const date = session.postingDate ?? session.submittedAt?.slice(0, 10);
  if (!date || !session.customer?.number) {
    const t = await toastController.create({
      message: 'No posting date or customer on this session.',
      duration: 3000,
      color: 'warning',
      position: 'bottom',
    });
    await t.present();
    return;
  }
  fetchingOrderNo.value = true;
  try {
    type BCData = { data?: Array<Record<string, unknown>> };
    const customerNo = session.customer.number;
    const needSales   = session.salesOrders.length > 0 && !session.salesOrderSeries;
    const needReturns = session.returnOrders.length > 0 && !session.returnOrderSeries;
    const [soRes, sroRes] = await Promise.allSettled([
      needSales   ? ApiService.getBCSalesOrders(date, customerNo)       : Promise.resolve(null),
      needReturns ? ApiService.getBCSalesReturnOrders(date, customerNo) : Promise.resolve(null),
    ]);
    let salesOrderSeries   = session.salesOrderSeries;
    let returnOrderSeries  = session.returnOrderSeries;

    function matchOrder(orders: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
      return orders.find((o) => o.sellToCustomerNo === customerNo);
    }

    if (soRes.status === 'fulfilled' && soRes.value !== null) {
      const orders = (soRes.value as BCData)?.data ?? [];
      const match  = matchOrder(orders);
      // BC's custom sales-order/return-order APIs return the document number as
      // "number" — there is no "no" field. Reading .no here always came back
      // undefined, so a real match was silently treated as "not found" and the
      // series number was never captured (same bug affected capture at submission
      // time — see useOrderSubmission.ts).
      if (match?.number) salesOrderSeries = match.number as string;
    }
    if (sroRes.status === 'fulfilled' && sroRes.value !== null) {
      const orders = (sroRes.value as BCData)?.data ?? [];
      const match  = matchOrder(orders);
      if (match?.number) returnOrderSeries = match.number as string;
    }
    const didFind =
      (needSales   && salesOrderSeries   !== session.salesOrderSeries) ||
      (needReturns && returnOrderSeries  !== session.returnOrderSeries);
    if (didFind) {
      const updated: ScanSession = { ...session, salesOrderSeries, returnOrderSeries };
      StorageService.saveSession(updated);
      sessionStore.loadFromStorage();
      ApiService.saveSessionHistory(updated).catch(() => {});
      selectedSession.value = updated;
      const parts: string[] = [];
      if (needSales   && salesOrderSeries)   parts.push(`Sales: ${salesOrderSeries}`);
      if (needReturns && returnOrderSeries)  parts.push(`Returns: ${returnOrderSeries}`);
      const t = await toastController.create({
        message: `Saved — ${parts.join(' · ')}`,
        duration: 4000,
        color: 'success',
        position: 'bottom',
      });
      await t.present();
    } else {
      const t = await toastController.create({
        message: 'No matching BC order found for this customer on the posting date.',
        duration: 4000,
        color: 'warning',
        position: 'bottom',
      });
      await t.present();
    }
  } catch {
    const t = await toastController.create({
      message: 'Failed to fetch from BC. Check your connection.',
      duration: 3000,
      color: 'danger',
      position: 'bottom',
    });
    await t.present();
  } finally {
    fetchingOrderNo.value = false;
  }
}

/* ─── BC Orders ─── */
type BCOrder = Record<string, unknown>;

const bcDate = ref(new Date().toISOString().split('T')[0]);
const bcSalesOrders = ref<BCOrder[]>([]);
const bcReturnOrders = ref<BCOrder[]>([]);
const bcLoading = ref(false);
const bcError = ref('');

const selectedBCOrder = ref<BCOrder | null>(null);
const selectedBCType = ref<'sales' | 'returns'>('sales');
const bcDetailLines = ref<BCOrder[]>([]);
const bcDetailLoading = ref(false);

function bcStatusColor(status: string | undefined): string {
  switch ((status ?? '').toLowerCase()) {
    case 'released': return 'success';
    case 'pending approval': return 'warning';
    case 'open': return 'primary';
    default: return 'medium';
  }
}

/** BC's sales-order / return-order list APIs return every rep's orders for the date —
 *  there's no server-side "submitted by me" filter. Each order carries `submittedBy`
 *  (the rep's display name, set at submission time — see SubmitPage.vue), so restrict
 *  to the logged-in user's own orders here. Orders with no submittedBy (posted directly
 *  in BC, or from before this field was tracked) can't be attributed to anyone and are
 *  excluded rather than shown to everyone. */
function mineOnly(orders: BCOrder[]): BCOrder[] {
  const currentUser = StorageService.getAuth()?.user?.displayName?.trim().toLowerCase();
  if (!currentUser) return [];
  return orders.filter((o) => {
    const by = o.submittedBy;
    return typeof by === 'string' && by.trim().toLowerCase() === currentUser;
  });
}

async function fetchBCOrders() {
  bcLoading.value = true;
  bcError.value = '';
  try {
    const [soRes, sroRes] = await Promise.allSettled([
      ApiService.getBCSalesOrders(bcDate.value),
      ApiService.getBCSalesReturnOrders(bcDate.value),
    ]);
    bcSalesOrders.value = soRes.status === 'fulfilled'
      ? mineOnly((soRes.value as { data?: BCOrder[] })?.data ?? [])
      : [];
    bcReturnOrders.value = sroRes.status === 'fulfilled'
      ? mineOnly((sroRes.value as { data?: BCOrder[] })?.data ?? [])
      : [];
    if (soRes.status === 'rejected' && sroRes.status === 'rejected') {
      bcError.value = 'Could not fetch orders from BC. Check your connection.';
    }
  } catch {
    bcError.value = 'Failed to fetch BC orders.';
  } finally {
    bcLoading.value = false;
  }
}

function switchToBCOrders() {
  activeFilter.value = 'bc';
  fetchBCOrders();
}

watch(bcDate, () => {
  if (activeFilter.value === 'bc') fetchBCOrders();
});

async function openBCDetail(order: BCOrder, type: 'sales' | 'returns') {
  selectedBCOrder.value = order;
  selectedBCType.value = type;
  bcDetailLines.value = [];
  bcDetailLoading.value = true;
  try {
    const orderId = order.id as string;
    const res = type === 'sales'
      ? await ApiService.getBCSalesOrderLines(orderId)
      : await ApiService.getBCSalesReturnOrderLines(orderId);
    bcDetailLines.value = ((res as { data?: BCOrder[] })?.data ?? []) as BCOrder[];
  } catch {
    bcDetailLines.value = [];
  } finally {
    bcDetailLoading.value = false;
  }
}

/* ─── Retry ─── */
async function handleRetry(session: ScanSession) {
  selectedSession.value = null;
  await new Promise((r) => setTimeout(r, 300)); // let modal dismiss
  sessionStore.retryFailedSession(session);
  router.push('/app/submit');
}

/* ─── Download single session ─── */
function downloadSingle(session: ScanSession) {
  const lines = buildSessionLines(session);
  const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const safeName = (session.customer?.displayName ?? 'session').replace(/[^a-z0-9]/gi, '_').toLowerCase();
  a.download = `rgmc-${safeName}-${session.createdAt.slice(0, 10)}.txt`;
  a.click();
  URL.revokeObjectURL(url);
}

/* ─── Download all history ─── */
function downloadHistory() {
  const sessions = filteredSessions.value;
  if (!sessions.length) return;

  const lines: string[] = [
    'RGMC CONSIGNMENT - GARMENTS — SESSION HISTORY',
    `Exported : ${new Date().toLocaleString('en-PH')}`,
    `Filter   : ${activeFilter.value.toUpperCase()}`,
    '='.repeat(64),
    '',
  ];

  sessions.forEach((s, idx) => {
    lines.push(`[${idx + 1}] ${s.customer?.displayName ?? 'No customer'}`);
    lines.push(...buildSessionLines(s).slice(0, -1)); // skip trailing blank
    lines.push('');
  });

  const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `rgmc-history-${new Date().toISOString().slice(0, 10)}.txt`;
  a.click();
  URL.revokeObjectURL(url);
}

function buildSessionLines(s: ScanSession): string[] {
  const lines: string[] = [];
  const sep = '-'.repeat(64);

  lines.push(`Customer : ${s.customer?.displayName ?? '—'}`);
  lines.push(`Brand    : ${s.brand.displayName}`);
  lines.push(`User     : ${s.user.displayName}`);
  lines.push(`Posting Date : ${s.postingDate ? formatDate(s.postingDate) : '—'}`);
  lines.push(`Status   : ${s.status.toUpperCase()}`);
  if (s.salesOrderSeries) lines.push(`SO#      : ${s.salesOrderSeries}`);
  if (s.returnOrderSeries) lines.push(`SRO#     : ${s.returnOrderSeries}`);
  if (s.status === 'failed' && s.errorMessage) lines.push(`Error    : ${s.errorMessage}`);
  lines.push(sep);

  if (s.salesOrders.length) {
    lines.push('SALES ORDERS');
    s.salesOrders.forEach((l, i) => {
      lines.push(`  ${i + 1}. ${l.itemName}`);
      lines.push(`     Code : ${l.itemNumber}`);
      lines.push(`     SRP  : ${formatCurrency(l.srp)}  Qty: ${l.quantity}  Disc: ${formatDiscount(l.discountType, l.discountValue)}`);
      lines.push(`     Total: ${formatCurrency(l.totalAmount)}`);
    });
    lines.push(`  Subtotal: ${formatCurrency(sessionSalesTotal(s))}`);
    lines.push('');
  }

  if (s.returnOrders.length) {
    lines.push('RETURN ORDERS');
    s.returnOrders.forEach((l, i) => {
      lines.push(`  ${i + 1}. ${l.itemName}`);
      lines.push(`     Code : ${l.itemNumber}`);
      lines.push(`     SRP  : ${formatCurrency(l.srp)}  Qty: ${l.quantity}  Disc: ${formatDiscount(l.discountType, l.discountValue)}`);
      lines.push(`     Total: ${formatCurrency(l.totalAmount)}`);
    });
    lines.push(`  Subtotal: ${formatCurrency(sessionReturnTotal(s))}`);
    lines.push('');
  }

  lines.push(`GRAND TOTAL: ${formatCurrency(sessionTotal(s))}`);
  lines.push('');

  return lines;
}
</script>

<style scoped>
/* ── Header ── */
.header-title {
  display: flex;
  align-items: center;
  gap: 8px;
}
.header-logo {
  width: 28px;
  height: 28px;
  object-fit: contain;
}

/* ── Filter chips ── */
.filter-toolbar {
  --background: var(--app-surface);
  --border-color: var(--app-border);
}
.filter-chips {
  display: flex;
  gap: 6px;
  padding: 8px 12px;
  overflow-x: auto;
  scrollbar-width: none;
}
.filter-chips::-webkit-scrollbar { display: none; }
.filter-chip {
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 600;
  height: 28px;
  margin: 0;
}
.filter-chip ion-icon { font-size: 14px; margin-right: 4px; }

/* ── Filter chip active transition ── */
.filter-chip { transition: color 0.18s ease, background 0.18s ease, opacity 0.18s ease; }

/* ── Sync error banner ── */
.sync-error-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px;
  padding: 10px 12px;
  border-radius: var(--app-radius);
  background: var(--app-danger-bg, rgba(var(--ion-color-danger-rgb), 0.08));
  border: 1px solid var(--app-error-border, rgba(var(--ion-color-danger-rgb), 0.3));
  color: var(--ion-color-danger);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.sync-error-banner ion-icon { font-size: 18px; flex-shrink: 0; }

/* ── Pending submission card ── */
.pending-card {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 12px;
  padding: 12px 14px;
  border-radius: var(--app-radius);
  background: rgba(var(--ion-color-primary-rgb), 0.08);
  border: 1px solid rgba(var(--ion-color-primary-rgb), 0.3);
  animation: fade-in 0.3s ease both;
}
.pending-card-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.pending-card-icon ion-spinner { width: 26px; height: 26px; color: var(--ion-color-primary); }
.pending-card-body { flex: 1; min-width: 0; }
.pending-card-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--app-fg);
  margin: 0;
}
.pending-card-sub {
  font-size: 12px;
  color: var(--app-text-muted);
  margin: 2px 0 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pending-card-rows {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 6px;
}
.pending-row {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--app-text-muted);
}
.pending-row ion-icon { font-size: 15px; }
.pending-row-spinner { width: 14px; height: 14px; color: var(--ion-color-primary); }

/* ── Empty states ── */
.empty-history {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 60px 24px;
  gap: 12px;
  animation: fade-in 0.3s ease both;
}
.empty-history ion-icon { font-size: 56px; }
.empty-history p {
  text-align: center;
  color: var(--app-text-muted);
  font-size: 14px;
  line-height: 1.6;
  margin: 0;
}

/* ── Session list rows ── */
.session-customer {
  font-weight: 700;
  font-size: var(--text-base);
  letter-spacing: var(--tracking-tight);
}
.session-meta {
  font-size: var(--text-xs);
  color: var(--app-text-muted);
}
.session-counts {
  font-size: var(--text-xs);
  color: var(--ion-color-medium);
}
.session-series {
  font-size: var(--text-xs);
  color: var(--app-gold);
  font-weight: 700;
  letter-spacing: var(--tracking-wide);
}
.session-error {
  font-size: var(--text-xs);
  color: var(--ion-color-danger);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 220px;
}
.item-end {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 5px;
}
.status-badge { font-size: var(--text-2xs); font-weight: 700; letter-spacing: var(--tracking-wide); }
.item-total {
  font-size: var(--text-base);
  font-weight: 800;
  color: var(--app-fg);
  letter-spacing: var(--tracking-tighter);
  font-variant-numeric: tabular-nums;
}

/* ── Session list stagger ── */
ion-list ion-item:nth-child(1) { animation: fade-slide-up 0.28s var(--ease-out-quart) 0.02s both; }
ion-list ion-item:nth-child(2) { animation: fade-slide-up 0.28s var(--ease-out-quart) 0.05s both; }
ion-list ion-item:nth-child(3) { animation: fade-slide-up 0.28s var(--ease-out-quart) 0.08s both; }
ion-list ion-item:nth-child(4) { animation: fade-slide-up 0.28s var(--ease-out-quart) 0.11s both; }
ion-list ion-item:nth-child(5) { animation: fade-slide-up 0.28s var(--ease-out-quart) 0.14s both; }
ion-list ion-item:nth-child(6) { animation: fade-slide-up 0.28s var(--ease-out-quart) 0.17s both; }
ion-list ion-item:nth-child(7) { animation: fade-slide-up 0.28s var(--ease-out-quart) 0.20s both; }
ion-list ion-item:nth-child(8) { animation: fade-slide-up 0.28s var(--ease-out-quart) 0.23s both; }

/* ── Grouped history tree (Month ▸ Store ▸ Session) ── */
.history-tree {
  padding: 4px 12px 24px;
}
.month-group {
  margin-bottom: 20px;
}
.month-group:nth-child(1) { animation: fade-slide-up 0.3s var(--ease-out-quart) 0.02s both; }
.month-group:nth-child(2) { animation: fade-slide-up 0.3s var(--ease-out-quart) 0.06s both; }
.month-group:nth-child(3) { animation: fade-slide-up 0.3s var(--ease-out-quart) 0.1s both; }
.month-group:nth-child(n+4) { animation: fade-slide-up 0.3s var(--ease-out-quart) 0.13s both; }

.month-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 4px 10px;
}
.month-label {
  font-size: var(--text-xs);
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: var(--tracking-wider);
  color: var(--app-gold);
  white-space: nowrap;
}
.month-rule {
  flex: 1;
  height: 1px;
  background: var(--app-border);
}
.month-count {
  font-size: var(--text-2xs);
  font-weight: 700;
  color: var(--app-text-muted);
  background: var(--app-surface);
  border: 1px solid var(--app-border);
  border-radius: 20px;
  padding: 2px 8px;
}

.store-group {
  margin-bottom: 8px;
}

.store-header {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 11px 12px;
  background: var(--app-surface);
  border: 1px solid var(--app-border);
  border-radius: var(--app-radius);
  font: inherit;
  color: inherit;
  cursor: pointer;
  text-align: left;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.store-header:hover,
.store-header:active {
  border-color: var(--app-gold);
}
.store-toggle-icon {
  flex-shrink: 0;
  font-size: 16px;
  padding: 3px;
  border-radius: 50%;
  background: var(--app-gold-pale);
  color: var(--app-gold);
  box-sizing: content-box;
}
.store-name {
  flex: 1;
  min-width: 0;
  font-size: var(--text-sm);
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
  color: var(--app-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.store-count {
  flex-shrink: 0;
  font-size: var(--text-2xs);
  font-weight: 700;
  color: var(--app-text-muted);
}
.store-total {
  flex-shrink: 0;
  font-size: var(--text-sm);
  font-weight: 800;
  color: var(--app-fg);
  font-variant-numeric: tabular-nums;
}

/* Collapse/expand via grid-rows — no JS height measuring needed. */
.store-sessions {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.26s var(--ease-out-quart);
}
.store-sessions--open {
  grid-template-rows: 1fr;
}
.store-sessions-inner {
  overflow: hidden;
}

.entry-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px 10px 14px;
  margin: 8px 0 0 14px;
  border-left: 2px solid var(--app-border);
  cursor: pointer;
  transition: border-color 0.15s ease;
}
.entry-item:hover,
.entry-item:focus-visible {
  border-left-color: var(--app-gold);
  outline: none;
}
.entry-icon {
  flex-shrink: 0;
  font-size: 18px;
  margin-top: 2px;
}
.entry-body {
  flex: 1;
  min-width: 0;
}
.entry-top-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.entry-date {
  font-size: var(--text-base);
  font-weight: 700;
  letter-spacing: var(--tracking-tight);
  color: var(--app-fg);
  margin: 0;
}
.entry-brand {
  font-size: var(--text-xs);
  color: var(--app-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.entry-counts {
  font-size: var(--text-xs);
  color: var(--ion-color-medium);
  margin: 2px 0 0;
}
.entry-end {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 5px;
}
.entry-total {
  font-size: var(--text-sm);
  font-weight: 800;
  color: var(--app-fg);
  letter-spacing: var(--tracking-tighter);
  font-variant-numeric: tabular-nums;
}

/* ══════════ DETAIL MODAL ══════════ */
.detail-content {
  --background: var(--app-surface-alt);
}

/* Info card */
.info-card {
  margin: 16px;
  border-radius: 12px;
  box-shadow: 0 1px 4px rgba(0,0,0,0.08);
}
.info-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.info-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.info-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--app-text-muted);
  min-width: 72px;
  letter-spacing: 0.2px;
}
.info-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--app-fg);
  text-align: right;
}
.series-num {
  color: var(--app-gold);
  letter-spacing: 0.5px;
}
.info-badge { font-size: 11px; }

.error-block {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 10px 12px;
  background: var(--app-danger-bg);
  border-radius: 8px;
  border: 1px solid var(--app-error-border);
}
.error-block ion-icon { flex-shrink: 0; font-size: 18px; margin-top: 2px; }
.error-block-body { flex: 1; }
.error-block p {
  font-size: 13px;
  color: var(--ion-color-danger);
  margin: 0 0 8px;
  line-height: 1.5;
}
.error-block-fallback { opacity: 0.6; }
.report-btn {
  --border-radius: 7px;
  height: 28px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.3px;
}

/* Section blocks */
.section-block {
  margin: 0 16px 16px;
}
.section-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 0 6px;
}
.section-header h2 {
  font-size: 14px;
  font-weight: 700;
  margin: 0;
  flex: 1;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--app-fg);
}
.count-badge { font-size: 11px; }

.line-list {
  background: var(--app-surface);
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--app-border);
}

.line-item {
  --padding-start: 12px;
  --inner-padding-end: 12px;
}

.line-name {
  font-size: 14px;
  font-weight: 600;
}
.line-meta {
  font-size: 11px;
  color: var(--app-text-muted);
}
.line-desc {
  font-size: 11px;
  color: var(--app-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.line-price-row {
  font-size: 12px;
  color: var(--ion-color-medium);
}
.line-total {
  font-size: 14px;
  font-weight: 700;
}

.subtotal-row {
  display: flex;
  justify-content: space-between;
  padding: 10px 12px;
  background: var(--app-gold-pale);
  border-radius: 0 0 10px 10px;
  border: 1px solid var(--app-border);
  border-top: none;
}
.subtotal-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--app-fg);
}
.subtotal-value {
  font-size: var(--text-sm);
  font-weight: 700;
  color: var(--app-gold);
  font-variant-numeric: tabular-nums;
}

/* Grand total */
.grand-total-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin: 0 16px 12px;
  padding: 16px 20px;
  background: var(--app-dark);
  border-radius: var(--app-radius-lg);
  border: 1px solid rgba(160, 115, 32, 0.2);
}
.grand-total-label {
  font-size: var(--text-xs);
  font-weight: 700;
  color: rgba(255,255,255,0.45);
  text-transform: uppercase;
  letter-spacing: var(--tracking-wider);
}
.grand-total-value {
  font-size: var(--text-2xl);
  font-weight: 800;
  color: var(--app-gold);
  letter-spacing: var(--tracking-tighter);
  font-variant-numeric: tabular-nums;
}

/* Retry */
.retry-wrap {
  padding-top: 8px;
}
.retry-hint {
  font-size: 12px;
  color: var(--app-text-muted);
  text-align: center;
  margin: 8px 0 0;
  line-height: 1.5;
}

/* ── Detail modal content entrance ── */
.info-card      { animation: fade-slide-up 0.32s var(--ease-out-quart) both; }
.section-block  { animation: fade-slide-up 0.32s var(--ease-out-quart) 0.06s both; }
.grand-total-row { animation: fade-slide-up 0.32s var(--ease-out-quart) 0.13s both; }
.retry-wrap     { animation: fade-slide-up 0.32s var(--ease-out-quart) 0.17s both; }

/* ── Minimalist overrides ── */
.history--minimalist .grand-total-row {
  background: #f0f0f0;
  border-color: #e4e4e4;
}
.history--minimalist .grand-total-label { color: rgba(0, 0, 0, 0.4); }

/* ── BC Orders Panel ── */
.bc-panel {
  padding-bottom: 32px;
}

.bc-panel-intro {
  padding: 10px 16px 0;
  font-size: 12px;
  color: var(--app-text-muted);
  margin: 0;
  line-height: 1.5;
}

.bc-date-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  margin: 12px;
  background: var(--app-surface);
  border: 1px solid var(--app-border);
  border-radius: 10px;
}
.bc-date-icon {
  font-size: 16px;
  color: var(--app-text-muted);
  flex-shrink: 0;
}
.bc-date-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  font-size: 14px;
  font-weight: 600;
  color: var(--app-fg);
  font-family: inherit;
}

.bc-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 40px 24px;
  color: var(--app-text-muted);
  font-size: 14px;
}

.bc-group {
  margin: 0 12px 16px;
}
.bc-group-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 4px 6px;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--app-text-muted);
}
.bc-group-header ion-icon { font-size: 15px; }
.bc-group-header span { flex: 1; }

.bc-list {
  background: var(--app-surface);
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--app-border);
}

.bc-status-badge { font-size: 10px; font-weight: 700; letter-spacing: 0.3px; }

.bc-lines-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  color: var(--app-text-muted);
  font-size: 13px;
  background: var(--app-surface);
  border-radius: 10px;
  border: 1px solid var(--app-border);
}

.bc-no-lines {
  text-align: center;
  padding: 20px;
  font-size: 13px;
  color: var(--app-text-muted);
  background: var(--app-surface);
  border-radius: 10px;
  border: 1px solid var(--app-border);
}
</style>
