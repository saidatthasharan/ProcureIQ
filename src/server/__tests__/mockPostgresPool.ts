import { REQUIRED_PHASE_F2_TABLES } from '../database/migrationRegistry.ts';
import {
  IPostgresPool,
  IPostgresPoolClient,
  IPostgresQueryResult,
} from '../database/postgresClient.ts';

export interface RecordedSqlCommand {
  sql: string;
  params: unknown[];
  activeRole: string;
  sessionVars: Record<string, string>;
}

export interface StatefulMockPostgresPoolOptions {
  deployedTables?: readonly string[];
  rolePrivilegeMap?: Record<string, { rolsuper: boolean; rolbypassrls: boolean }>;
  failOnSqlPattern?: RegExp;
  failOnConnect?: boolean;
}

/**
 * Deterministic, stateful PostgreSQL relational catalog & transaction simulator
 * for testing `PostgresPhaseF2RepositoryRegistry`, `executeTenantScopedTransaction`,
 * and `SupabasePostgresAdapter` without connecting to external cloud infrastructure.
 *
 * Enforces:
 * - Explicit transaction boundaries (`BEGIN` / `COMMIT` / `ROLLBACK` / `RESET ALL`)
 * - Transaction-scoped `SET LOCAL ROLE` and `set_config(..., is_local=true)`
 * - Row-Level Security tenant isolation via `procureiq.org_id` session variable
 * - Atomic rollback of uncommitted mutations on transaction failure
 * - Zero session-variable leakage across pooled client releases
 */
export class StatefulMockPostgresPool implements IPostgresPool {
  public readonly commandLog: RecordedSqlCommand[] = [];
  public deployedTables: string[];
  public rolePrivilegeMap: Record<
    string,
    { rolsuper: boolean; rolbypassrls: boolean }
  >;
  public failOnSqlPattern: RegExp | null;
  public failOnConnect: boolean;
  public ended = false;
  public activeCheckedOutClients = 0;
  public lastReleasedClientSessionVars: Record<string, string> = {};
  public lastReleasedClientRole = 'postgres';

  // Relational tables persisted across client checkouts & simulated app restarts
  private tables: Record<string, Array<Record<string, unknown>>> = {};

  constructor(options: StatefulMockPostgresPoolOptions = {}) {
    this.deployedTables = [
      ...(options.deployedTables ?? REQUIRED_PHASE_F2_TABLES),
    ];
    this.rolePrivilegeMap = options.rolePrivilegeMap ?? {
      procureiq_app: { rolsuper: false, rolbypassrls: false },
      postgres: { rolsuper: true, rolbypassrls: true },
      bypass_test_role: { rolsuper: false, rolbypassrls: true },
    };
    this.failOnSqlPattern = options.failOnSqlPattern ?? null;
    this.failOnConnect = Boolean(options.failOnConnect);

    for (const tbl of REQUIRED_PHASE_F2_TABLES) {
      this.tables[tbl] = [];
    }
  }

  private cloneTables(
    src: Record<string, Array<Record<string, unknown>>>
  ): Record<string, Array<Record<string, unknown>>> {
    return structuredClone(src);
  }

  public async query<TRow = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<IPostgresQueryResult<TRow>> {
    const client = await this.connect();
    try {
      return await client.query<TRow>(sql, params);
    } finally {
      client.release();
    }
  }

  public async connect(): Promise<IPostgresPoolClient> {
    if (this.ended) {
      throw new Error('Cannot acquire client from an ended PostgreSQL pool');
    }
    if (this.failOnConnect) {
      throw new Error(
        'connect ECONNREFUSED 127.0.0.1:5432 (postgresql://procureiq_user:super-secret-password@127.0.0.1:5432/procureiq)'
      );
    }
    this.activeCheckedOutClients++;
    let inTransaction = false;
    let activeRole = 'postgres';
    let sessionVars: Record<string, string> = {};
    let txWorkingTables: Record<string, Array<Record<string, unknown>>> | null =
      null;
    let released = false;

    const getTargetTables = () =>
      inTransaction && txWorkingTables ? txWorkingTables : this.tables;

    const client: IPostgresPoolClient = {
      query: async <TRow = Record<string, unknown>>(
        rawSql: string,
        params: unknown[] = []
      ): Promise<IPostgresQueryResult<TRow>> => {
        const sql = rawSql.replace(/\s+/g, ' ').trim();
        this.commandLog.push({
          sql,
          params: [...params],
          activeRole,
          sessionVars: { ...sessionVars },
        });

        if (this.failOnSqlPattern && this.failOnSqlPattern.test(sql)) {
          throw new Error(`Simulated SQL failure on pattern: ${sql}`);
        }

        // 1. Transaction lifecycle commands
        if (/^BEGIN$/i.test(sql)) {
          inTransaction = true;
          txWorkingTables = this.cloneTables(this.tables);
          return { rows: [], rowCount: 0 };
        }
        if (/^COMMIT$/i.test(sql)) {
          if (inTransaction && txWorkingTables) {
            this.tables = txWorkingTables;
          }
          inTransaction = false;
          txWorkingTables = null;
          activeRole = 'postgres';
          sessionVars = {};
          return { rows: [], rowCount: 0 };
        }
        if (/^ROLLBACK$/i.test(sql)) {
          inTransaction = false;
          txWorkingTables = null;
          activeRole = 'postgres';
          sessionVars = {};
          return { rows: [], rowCount: 0 };
        }
        if (/^RESET ALL$/i.test(sql)) {
          activeRole = 'postgres';
          sessionVars = {};
          return { rows: [], rowCount: 0 };
        }

        // 2. Role switching & privilege introspection
        const setLocalRoleMatch = sql.match(/^SET LOCAL ROLE ([a-zA-Z0-9_]+)$/i);
        if (setLocalRoleMatch) {
          activeRole = setLocalRoleMatch[1]!;
          return { rows: [], rowCount: 0 };
        }

        if (/FROM pg_roles WHERE rolname = current_user/i.test(sql)) {
          const priv = this.rolePrivilegeMap[activeRole] ?? {
            rolsuper: false,
            rolbypassrls: false,
          };
          return {
            rows: [
              {
                rolname: activeRole,
                rolsuper: priv.rolsuper,
                rolbypassrls: priv.rolbypassrls,
              } as unknown as TRow,
            ],
            rowCount: 1,
          };
        }

        // 3. Transaction-local session configuration
        if (sql.includes("set_config('request.jwt.claim.sub'")) {
          if (sql.includes("set_config('request.jwt.claims'")) {
            sessionVars['request.jwt.claim.sub'] = String(params[0] ?? '');
            sessionVars['request.jwt.claims'] = String(params[1] ?? '');
            sessionVars['procureiq.org_id'] = String(params[2] ?? '');
            sessionVars['procureiq.user_role'] = String(params[3] ?? '');
            sessionVars['procureiq.environment_scope'] = String(params[4] ?? '');
            sessionVars['procureiq.actor_identity'] = String(params[5] ?? '');
            if (sql.includes("set_config('procureiq.auth_user_id'")) {
              sessionVars['procureiq.auth_user_id'] = String(params[0] ?? '');
            }
          } else {
            sessionVars['request.jwt.claim.sub'] = String(params[0] ?? '');
            sessionVars['procureiq.org_id'] = String(params[1] ?? '');
            sessionVars['procureiq.user_role'] = String(params[2] ?? '');
            sessionVars['procureiq.environment_scope'] = String(params[3] ?? '');
            sessionVars['procureiq.actor_identity'] = String(params[4] ?? '');
          }
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("set_config('procureiq.health_probe'")) {
          sessionVars['procureiq.health_probe'] = String(params[0] ?? '');
          return { rows: [], rowCount: 1 };
        }

        // 4. Health & catalog introspection
        if (/^SELECT 1 AS ok$/i.test(sql)) {
          return { rows: [{ ok: 1 } as unknown as TRow], rowCount: 1 };
        }
        if (/FROM information_schema\.tables/i.test(sql)) {
          const requested = Array.isArray(params[0])
            ? (params[0] as string[])
            : [];
          const found = this.deployedTables
            .filter((t) => requested.includes(t))
            .map((t) => ({ table_name: t } as unknown as TRow));
          return { rows: found, rowCount: found.length };
        }

        const store = getTargetTables();
        const rlsOrgId = sessionVars['procureiq.org_id'];

        const assertRlsWriteOrg = (targetOrgId: unknown) => {
          if (rlsOrgId && String(targetOrgId) !== rlsOrgId) {
            throw new Error(
              `new row violates row-level security policy (session org "${rlsOrgId}" vs row org "${String(
                targetOrgId
              )}")`
            );
          }
        };

        // 5. organisations
        if (/^INSERT INTO public\.organisations/i.test(sql)) {
          const [id, slug, name, base_currency, created_at, updated_at] = params;
          assertRlsWriteOrg(id);
          const existing = store.organisations.find((o) => o.id === id);
          if (existing) {
            existing.updated_at = updated_at;
            return { rows: [existing as unknown as TRow], rowCount: 1 };
          }
          const row = {
            id,
            slug,
            name,
            base_currency,
            created_at,
            updated_at,
          };
          store.organisations.push(row);
          return { rows: [row as unknown as TRow], rowCount: 1 };
        }
        if (/FROM public\.organisations WHERE id = \$1/i.test(sql)) {
          const rows = store.organisations.filter(
            (o) => o.id === params[0] && (!rlsOrgId || o.id === rlsOrgId)
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        // 6. users & organisation_memberships
        if (/^INSERT INTO public\.users/i.test(sql)) {
          const hasExplicitIsActive = params.length === 8;
          const id = params[0];
          const auth_user_id = params[1];
          const email = params[2];
          const full_name = params[3];
          const default_role = params[4];
          const is_active = hasExplicitIsActive ? Boolean(params[5]) : true;
          const created_at = hasExplicitIsActive ? params[6] : params[5];
          const updated_at = hasExplicitIsActive ? params[7] : params[6];

          const existing = store.users.find(
            (u) => u.auth_user_id === auth_user_id
          );
          if (existing) {
            existing.email = email;
            existing.full_name = full_name;
            existing.default_role = default_role;
            if (hasExplicitIsActive) {
              existing.is_active = is_active;
            }
            existing.updated_at = updated_at;
            return {
              rows: [{ id: existing.id } as unknown as TRow],
              rowCount: 1,
            };
          }
          const row = {
            id,
            auth_user_id,
            email,
            full_name,
            default_role,
            is_active,
            created_at,
            updated_at,
          };
          store.users.push(row);
          return { rows: [{ id: row.id } as unknown as TRow], rowCount: 1 };
        }
        if (/FROM public\.users WHERE auth_user_id = \$1/i.test(sql)) {
          const authUserId = params[0];
          const rows = store.users.filter((u) => u.auth_user_id === authUserId);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/^INSERT INTO public\.organisation_memberships/i.test(sql)) {
          const [org_id, user_id, role, created_at] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.organisation_memberships.find(
            (m) => m.org_id === org_id && m.user_id === user_id
          );
          if (existing) {
            existing.role = role;
          } else {
            store.organisation_memberships.push({
              org_id,
              user_id,
              role,
              is_primary_org: true,
              created_at,
            });
          }
          return { rows: [], rowCount: 1 };
        }
        if (
          /FROM public\.organisation_memberships om JOIN public\.users u ON u\.id = om\.user_id WHERE u\.auth_user_id = \$1/i.test(
            sql
          )
        ) {
          const authUserId = params[0];
          const u = store.users.find((usr) => usr.auth_user_id === authUserId);
          if (!u) {
            return { rows: [], rowCount: 0 };
          }
          const rows = store.organisation_memberships
            .filter((m) => m.user_id === u.id)
            .map((m) => ({
              user_id: m.user_id,
              org_id: m.org_id,
              email: u.email,
              full_name: u.full_name,
              role: m.role,
              is_active: u.is_active,
              created_at: m.created_at,
            }));
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (
          /SELECT COUNT\(\*\)::int AS cnt FROM public\.organisation_memberships WHERE org_id = \$1/i.test(
            sql
          )
        ) {
          const orgId = params[0];
          const cnt = store.organisation_memberships.filter(
            (m) => m.org_id === orgId
          ).length;
          return {
            rows: [{ cnt } as unknown as TRow],
            rowCount: 1,
          };
        }
        if (/FROM public\.organisation_memberships om JOIN public\.users u/i.test(sql)) {
          const orgId = params[0];
          const rows = store.organisation_memberships
            .filter(
              (m) =>
                m.org_id === orgId && (!rlsOrgId || m.org_id === rlsOrgId)
            )
            .map((m) => {
              const u = store.users.find((usr) => usr.id === m.user_id);
              return {
                user_id: m.user_id,
                org_id: m.org_id,
                email: u?.email ?? 'actor@procureiq.internal',
                full_name: u?.full_name ?? 'Actor',
                role: m.role,
                is_active: u?.is_active ?? true,
                created_at: m.created_at,
              };
            });
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        // 7. rfx_events
        if (/^SELECT id FROM public\.rfx_events WHERE id = \$1/i.test(sql)) {
          const rows = store.rfx_events.filter((r) => r.id === params[0]);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/^SELECT id, org_id, environment_scope FROM public\.rfx_events WHERE id = \$1/i.test(sql)) {
          const rows = store.rfx_events.filter((r) => r.id === params[0]);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/^INSERT INTO public\.rfx_events/i.test(sql)) {
          const [
            id,
            org_id,
            environment_scope,
            code,
            title,
            status,
            base_currency,
            delivery_days,
            payment_days,
            incoterms,
            quote_validity_days,
            warranty_and_defect_liability,
            scope_summary,
            ocr_threshold_pct,
            gst_baseline_pct,
            block_historical_rates,
            created_at,
            updated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          store.rfx_events.push({
            id,
            org_id,
            environment_scope,
            code,
            title,
            status,
            base_currency,
            delivery_days,
            payment_days,
            incoterms,
            quote_validity_days,
            warranty_and_defect_liability,
            scope_summary,
            ocr_threshold_pct,
            gst_baseline_pct,
            block_historical_rates,
            created_at,
            updated_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (/^UPDATE public\.rfx_events/i.test(sql)) {
          const [
            id,
            org_id,
            title,
            status,
            base_currency,
            delivery_days,
            payment_days,
            incoterms,
            quote_validity_days,
            warranty_and_defect_liability,
            scope_summary,
            ocr_threshold_pct,
            gst_baseline_pct,
            block_historical_rates,
            updated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const row = store.rfx_events.find(
            (r) => r.id === id && r.org_id === org_id
          );
          if (row) {
            Object.assign(row, {
              title,
              status,
              base_currency,
              delivery_days,
              payment_days,
              incoterms,
              quote_validity_days,
              warranty_and_defect_liability,
              scope_summary,
              ocr_threshold_pct,
              gst_baseline_pct,
              block_historical_rates,
              updated_at,
            });
          }
          return { rows: [], rowCount: row ? 1 : 0 };
        }
        if (/FROM public\.rfx_events WHERE id = \$1/i.test(sql)) {
          const rows = store.rfx_events.filter((r) => r.id === params[0]);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/FROM public\.rfx_events WHERE org_id = \$1 AND environment_scope = \$2/i.test(sql)) {
          const rows = store.rfx_events.filter(
            (r) =>
              r.org_id === params[0] &&
              r.environment_scope === params[1] &&
              (!rlsOrgId || r.org_id === rlsOrgId)
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        // 8. rfx_line_items
        if (/^INSERT INTO public\.rfx_line_items/i.test(sql)) {
          const [
            id,
            org_id,
            rfx_id,
            item_number,
            sku_code,
            description,
            category,
            technical_spec,
            quantity,
            standard_uom,
            baseline_unit_price_inr,
            approval_status,
            ai_confidence_pct,
            created_at,
            updated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.rfx_line_items.find(
            (li) => li.id === id && li.org_id === org_id && li.rfx_id === rfx_id
          );
          const next = {
            id,
            org_id,
            rfx_id,
            item_number,
            sku_code,
            description,
            category,
            technical_spec,
            quantity,
            standard_uom,
            baseline_unit_price_inr,
            approval_status,
            ai_confidence_pct,
            created_at,
            updated_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.rfx_line_items.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.rfx_line_items WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.rfx_line_items
            .filter((li) => li.org_id === params[0] && li.rfx_id === params[1])
            .sort((a, b) => Number(a.item_number) - Number(b.item_number));
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        // 9. questionnaire_questions & vendor_questionnaire_responses
        if (/^INSERT INTO public\.questionnaire_questions/i.test(sql)) {
          const [
            id,
            org_id,
            rfx_id,
            section,
            question_text,
            mandatory_criterion,
            weight_pct,
            verification_method,
            created_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.questionnaire_questions.find(
            (q) => q.id === id && q.org_id === org_id && q.rfx_id === rfx_id
          );
          const next = {
            id,
            org_id,
            rfx_id,
            section,
            question_text,
            mandatory_criterion,
            weight_pct,
            verification_method,
            created_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.questionnaire_questions.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.questionnaire_questions WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.questionnaire_questions.filter(
            (q) => q.org_id === params[0] && q.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        if (/^INSERT INTO public\.vendor_questionnaire_responses/i.test(sql)) {
          const [
            org_id,
            rfx_id,
            question_id,
            supplier_id,
            answer_text,
            score,
            passed_mandatory_check,
            evidence_document,
            buyer_verified,
            failure_reason,
            updated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.vendor_questionnaire_responses.find(
            (r) =>
              r.org_id === org_id &&
              r.rfx_id === rfx_id &&
              r.question_id === question_id &&
              r.supplier_id === supplier_id
          );
          const next = {
            org_id,
            rfx_id,
            question_id,
            supplier_id,
            answer_text,
            score,
            passed_mandatory_check,
            evidence_document,
            buyer_verified,
            failure_reason,
            updated_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.vendor_questionnaire_responses.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.vendor_questionnaire_responses WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.vendor_questionnaire_responses.filter(
            (r) => r.org_id === params[0] && r.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        // 10. suppliers, rfx_suppliers, supplier_qualifications
        if (/^INSERT INTO public\.suppliers/i.test(sql)) {
          const [
            id,
            org_id,
            code,
            legal_name,
            short_name,
            location,
            contact_person,
            contact_email,
            default_currency,
            created_at,
            updated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.suppliers.find(
            (s) => s.id === id && s.org_id === org_id
          );
          const next = {
            id,
            org_id,
            code,
            legal_name,
            short_name,
            location,
            contact_person,
            contact_email,
            default_currency,
            created_at,
            updated_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.suppliers.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/^INSERT INTO public\.rfx_suppliers/i.test(sql)) {
          const [
            org_id,
            rfx_id,
            supplier_id,
            processing_status,
            validation_status,
            questionnaire_status,
            extraction_confidence_pct,
            delivery_lead_time_days,
            payment_terms_quoted,
            freight_policy,
            freight_extra_pct,
            footnote_discount_pct,
            gst_policy,
            clarification_requested,
            clarification_note,
            invited_at,
            updated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.rfx_suppliers.find(
            (rs) =>
              rs.org_id === org_id &&
              rs.rfx_id === rfx_id &&
              rs.supplier_id === supplier_id
          );
          const next = {
            org_id,
            rfx_id,
            supplier_id,
            processing_status,
            validation_status,
            questionnaire_status,
            extraction_confidence_pct,
            delivery_lead_time_days,
            payment_terms_quoted,
            freight_policy,
            freight_extra_pct,
            footnote_discount_pct,
            gst_policy,
            clarification_requested,
            clarification_note,
            invited_at,
            updated_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.rfx_suppliers.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.rfx_suppliers rs JOIN public\.suppliers s/i.test(sql)) {
          const rows = store.rfx_suppliers
            .filter((rs) => rs.org_id === params[0] && rs.rfx_id === params[1])
            .map((rs) => {
              const sup = store.suppliers.find(
                (s) => s.id === rs.supplier_id && s.org_id === rs.org_id
              )!;
              return {
                ...rs,
                legal_name: sup.legal_name,
                short_name: sup.short_name,
                location: sup.location,
                contact_person: sup.contact_person,
                contact_email: sup.contact_email,
                default_currency: sup.default_currency,
              };
            });
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/^INSERT INTO public\.supplier_qualifications/i.test(sql)) {
          const [
            org_id,
            rfx_id,
            supplier_id,
            passed_all_mandatory,
            weighted_score,
            failed_mandatory_count,
            disqualification_summary,
            evaluated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.supplier_qualifications.find(
            (sq) =>
              sq.org_id === org_id &&
              sq.rfx_id === rfx_id &&
              sq.supplier_id === supplier_id
          );
          const next = {
            org_id,
            rfx_id,
            supplier_id,
            passed_all_mandatory,
            weighted_score,
            failed_mandatory_count,
            disqualification_summary,
            evaluated_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.supplier_qualifications.push(next);
          }
          return { rows: [], rowCount: 1 };
        }

        // 11. unit_conversion_rules & extraction_exceptions
        if (/^INSERT INTO public\.unit_conversion_rules/i.test(sql)) {
          const [
            id,
            org_id,
            rfx_id,
            supplier_id,
            item_id,
            raw_uom,
            standard_uom,
            formula_description,
            multiplicative_factor,
            source_evidence,
            confidence_pct,
            buyer_verified,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.unit_conversion_rules.find(
            (r) => r.id === id && r.org_id === org_id && r.rfx_id === rfx_id
          );
          const next = {
            id,
            org_id,
            rfx_id,
            supplier_id,
            item_id,
            raw_uom,
            standard_uom,
            formula_description,
            multiplicative_factor,
            source_evidence,
            confidence_pct,
            buyer_verified,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.unit_conversion_rules.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.unit_conversion_rules WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.unit_conversion_rules.filter(
            (r) => r.org_id === params[0] && r.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        if (/^INSERT INTO public\.extraction_exceptions/i.test(sql)) {
          const [
            id,
            org_id,
            rfx_id,
            supplier_id,
            item_id,
            severity,
            exception_type,
            title,
            description,
            extracted_value_display,
            source_reference,
            source_snippet,
            confidence_pct,
            recommended_action,
            status,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.extraction_exceptions.find(
            (e) => e.id === id && e.org_id === org_id && e.rfx_id === rfx_id
          );
          const next = {
            id,
            org_id,
            rfx_id,
            supplier_id,
            item_id,
            severity,
            exception_type,
            title,
            description,
            extracted_value_display,
            source_reference,
            source_snippet,
            confidence_pct,
            recommended_action,
            status,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.extraction_exceptions.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.extraction_exceptions WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.extraction_exceptions.filter(
            (e) => e.org_id === params[0] && e.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        // 12. supplier_documents & supplier_document_versions
        if (/FROM public\.supplier_document_versions WHERE id = \$1 OR/i.test(sql)) {
          const rows = store.supplier_document_versions.filter(
            (v) =>
              v.id === params[0] ||
              (v.org_id === params[1] &&
                v.document_id === params[2] &&
                v.version_number === params[3])
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/^INSERT INTO public\.supplier_documents/i.test(sql)) {
          const [
            id,
            org_id,
            rfx_id,
            supplier_id,
            environment_scope,
            canonical_file_name,
            document_format,
            latest_version_number,
            is_synthetic,
            created_at,
            updated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.supplier_documents.find((d) => d.id === id);
          const next = {
            id,
            org_id,
            rfx_id,
            supplier_id,
            environment_scope,
            canonical_file_name,
            document_format,
            latest_version_number,
            is_synthetic,
            created_at,
            updated_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.supplier_documents.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/^INSERT INTO public\.supplier_document_versions/i.test(sql)) {
          const [
            id,
            org_id,
            document_id,
            rfx_id,
            supplier_id,
            version_number,
            file_name,
            mime_type,
            byte_length,
            sha256_content_hash,
            storage_bucket,
            storage_object_key,
            uploaded_by_actor,
            uploaded_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          store.supplier_document_versions.push({
            id,
            org_id,
            document_id,
            rfx_id,
            supplier_id,
            version_number,
            file_name,
            mime_type,
            byte_length,
            sha256_content_hash,
            storage_bucket,
            storage_object_key,
            uploaded_by_actor,
            uploaded_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.supplier_documents WHERE id = \$1/i.test(sql)) {
          const rows = store.supplier_documents.filter((d) => d.id === params[0]);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/FROM public\.supplier_documents WHERE org_id = \$1 AND environment_scope = \$2 AND rfx_id = \$3/i.test(sql)) {
          const rows = store.supplier_documents.filter(
            (d) =>
              d.org_id === params[0] &&
              d.environment_scope === params[1] &&
              d.rfx_id === params[2]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/FROM public\.supplier_document_versions WHERE org_id = \$1 AND document_id = \$2/i.test(sql)) {
          const rows = store.supplier_document_versions
            .filter((v) => v.org_id === params[0] && v.document_id === params[1])
            .sort((a, b) => Number(a.version_number) - Number(b.version_number));
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/FROM public\.supplier_document_versions WHERE org_id = \$1 AND rfx_id = \$2 ORDER BY uploaded_at DESC LIMIT 1/i.test(sql)) {
          const rows = store.supplier_document_versions.filter(
            (v) => v.org_id === params[0] && v.rfx_id === params[1]
          );
          const latest = rows[rows.length - 1];
          return {
            rows: latest ? ([latest] as unknown as TRow[]) : [],
            rowCount: latest ? 1 : 0,
          };
        }
        if (/FROM public\.supplier_document_versions v JOIN public\.supplier_documents d/i.test(sql)) {
          const ver = store.supplier_document_versions.find(
            (v) => v.id === params[0]
          );
          if (!ver) return { rows: [], rowCount: 0 };
          const doc = store.supplier_documents.find(
            (d) => d.id === ver.document_id && d.org_id === ver.org_id
          );
          if (!doc) return { rows: [], rowCount: 0 };
          return {
            rows: [
              {
                ...ver,
                environment_scope: doc.environment_scope,
              } as unknown as TRow,
            ],
            rowCount: 1,
          };
        }

        // 13. document_extraction_jobs, extracted_quotations, quotation_line_items, document_chunks
        if (/^INSERT INTO public\.document_extraction_jobs/i.test(sql)) {
          const [
            id,
            org_id,
            rfx_id,
            supplier_id,
            document_id,
            document_version_id,
            status,
            parser_used,
            average_ocr_confidence_pct,
            parsed_rows_count,
            chunks_indexed_count,
            exceptions_generated_count,
            error_message,
            started_at,
            completed_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.document_extraction_jobs.find((j) => j.id === id);
          const next = {
            id,
            org_id,
            rfx_id,
            supplier_id,
            document_id,
            document_version_id,
            status,
            parser_used,
            average_ocr_confidence_pct,
            parsed_rows_count,
            chunks_indexed_count,
            exceptions_generated_count,
            error_message,
            started_at,
            completed_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.document_extraction_jobs.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.document_extraction_jobs WHERE id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.document_extraction_jobs.filter(
            (j) => j.id === params[0] && j.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/FROM public\.document_extraction_jobs WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.document_extraction_jobs.filter(
            (j) => j.org_id === params[0] && j.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        if (/^UPDATE public\.extracted_quotations SET is_active_revision = FALSE/i.test(sql)) {
          for (const q of store.extracted_quotations) {
            if (
              q.org_id === params[0] &&
              q.rfx_id === params[1] &&
              q.supplier_id === params[2] &&
              q.is_active_revision
            ) {
              q.is_active_revision = false;
            }
          }
          return { rows: [], rowCount: 1 };
        }
        if (/^INSERT INTO public\.extracted_quotations/i.test(sql)) {
          const [
            id,
            org_id,
            rfx_id,
            supplier_id,
            document_version_id,
            extraction_job_id,
            currency_quoted,
            items_quoted_count,
            average_confidence_pct,
            is_active_revision,
            extracted_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          store.extracted_quotations.push({
            id,
            org_id,
            rfx_id,
            supplier_id,
            document_version_id,
            extraction_job_id,
            currency_quoted,
            items_quoted_count,
            average_confidence_pct,
            is_active_revision,
            extracted_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (/^INSERT INTO public\.quotation_line_items/i.test(sql)) {
          const [
            org_id,
            rfx_id,
            quotation_id,
            item_id,
            supplier_id,
            quoted,
            raw_quoted_price,
            raw_currency,
            raw_uom,
            conversion_factor_to_standard,
            conversion_rule_id,
            discount_applied_pct,
            freight_adjustment_pct,
            gst_normalisation_adjustment_pct,
            normalised_unit_price_inr,
            provisional_unit_price_inr,
            original_normalised_unit_price_inr,
            manual_override_applied,
            confidence_pct,
            source_reference,
            source_snippet,
            validation_status,
            buyer_verified,
            is_comparable,
            conflict_secondary_value_inr,
            exception_note,
            updated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          store.quotation_line_items.push({
            org_id,
            rfx_id,
            quotation_id,
            item_id,
            supplier_id,
            quoted,
            raw_quoted_price,
            raw_currency,
            raw_uom,
            conversion_factor_to_standard,
            conversion_rule_id,
            discount_applied_pct,
            freight_adjustment_pct,
            gst_normalisation_adjustment_pct,
            normalised_unit_price_inr,
            provisional_unit_price_inr,
            original_normalised_unit_price_inr,
            manual_override_applied,
            confidence_pct,
            source_reference,
            source_snippet,
            validation_status,
            buyer_verified,
            is_comparable,
            conflict_secondary_value_inr,
            exception_note,
            updated_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.extracted_quotations WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.extracted_quotations.filter(
            (q) => q.org_id === params[0] && q.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/FROM public\.quotation_line_items WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.quotation_line_items.filter(
            (c) => c.org_id === params[0] && c.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/^INSERT INTO public\.document_chunks/i.test(sql)) {
          const [
            id,
            org_id,
            environment_scope,
            rfx_id,
            supplier_id,
            document_version_id,
            chunk_index,
            section_type,
            source_reference,
            text_content,
            token_count,
            ocr_confidence_pct,
            is_adversarial_flagged,
            adversarial_pattern_matched,
            embedding_provider_type,
            embedding_model_id,
            is_test_approximation_embedding,
          ] = params;
          assertRlsWriteOrg(org_id);
          store.document_chunks.push({
            id,
            org_id,
            environment_scope,
            rfx_id,
            supplier_id,
            document_version_id,
            chunk_index,
            section_type,
            source_reference,
            text_content,
            token_count,
            ocr_confidence_pct,
            is_adversarial_flagged,
            adversarial_pattern_matched,
            embedding_provider_type,
            embedding_model_id,
            is_test_approximation_embedding,
          });
          return { rows: [], rowCount: 1 };
        }

        // 14. scenario_simulations, scenario_allocations, award_recommendations, award_approval_stages
        if (/^INSERT INTO public\.scenario_simulations/i.test(sql)) {
          const [
            id,
            org_id,
            rfx_id,
            name,
            strategy,
            single_target_supplier_id,
            included_supplier_ids,
            enforce_mandatory_quality_gate,
            include_unverified_assumptions,
            usd_to_inr_rate,
            apply_global_footnote_discount,
            standard_freight_override_pct,
            max_lead_time_days_filter,
            total_procurement_cost_inr,
            total_baseline_cost_inr,
            total_savings_inr,
            savings_pct,
            awarded_line_items_count,
            unallocated_line_items_count,
            eligible_vendors_count,
            decision_fingerprint,
            created_by_role,
            created_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const parsedJson =
            typeof included_supplier_ids === 'string'
              ? JSON.parse(included_supplier_ids)
              : included_supplier_ids;
          const existing = store.scenario_simulations.find(
            (s) => s.id === id && s.org_id === org_id
          );
          const next = {
            id,
            org_id,
            rfx_id,
            name,
            strategy,
            single_target_supplier_id,
            included_supplier_ids: parsedJson,
            enforce_mandatory_quality_gate,
            include_unverified_assumptions,
            usd_to_inr_rate,
            apply_global_footnote_discount,
            standard_freight_override_pct,
            max_lead_time_days_filter,
            total_procurement_cost_inr,
            total_baseline_cost_inr,
            total_savings_inr,
            savings_pct,
            awarded_line_items_count,
            unallocated_line_items_count,
            eligible_vendors_count,
            decision_fingerprint,
            created_by_role,
            created_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.scenario_simulations.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/^INSERT INTO public\.scenario_allocations/i.test(sql)) {
          const [
            org_id,
            scenario_id,
            rfx_id,
            item_id,
            awarded_supplier_id,
            unit_price_inr,
            extended_cost_inr,
            baseline_extended_cost_inr,
            savings_inr,
            allocation_reason,
          ] = params;
          assertRlsWriteOrg(org_id);
          store.scenario_allocations.push({
            org_id,
            scenario_id,
            rfx_id,
            item_id,
            awarded_supplier_id,
            unit_price_inr,
            extended_cost_inr,
            baseline_extended_cost_inr,
            savings_inr,
            allocation_reason,
          });
          return { rows: [], rowCount: 1 };
        }
        if (/SELECT included_supplier_ids FROM public\.scenario_simulations WHERE org_id = \$1 AND id = \$2/i.test(sql)) {
          const rows = store.scenario_simulations.filter(
            (s) => s.org_id === params[0] && s.id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/FROM public\.scenario_simulations WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.scenario_simulations.filter(
            (s) => s.org_id === params[0] && s.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        if (/^INSERT INTO public\.award_recommendations/i.test(sql)) {
          const [
            id,
            org_id,
            rfx_id,
            scenario_id,
            decision_fingerprint,
            fingerprint_algorithm_version,
            total_awarded_cost_inr,
            total_savings_inr,
            awarded_line_items_count,
            included_suppliers_count,
            status,
            created_at,
            updated_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.award_recommendations.find(
            (a) => a.id === id && a.org_id === org_id
          );
          const next = {
            id,
            org_id,
            rfx_id,
            scenario_id,
            decision_fingerprint,
            fingerprint_algorithm_version,
            total_awarded_cost_inr,
            total_savings_inr,
            awarded_line_items_count,
            included_suppliers_count,
            status,
            created_at,
            updated_at,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.award_recommendations.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/^INSERT INTO public\.award_approval_stages/i.test(sql)) {
          const [
            org_id,
            award_recommendation_id,
            rfx_id,
            stage_id,
            stage_order,
            required_role,
            role_title,
            status,
            approved_by_actor,
            approved_at,
            approved_fingerprint,
            stale_reason,
            comment,
          ] = params;
          assertRlsWriteOrg(org_id);
          const existing = store.award_approval_stages.find(
            (st) =>
              st.org_id === org_id &&
              st.award_recommendation_id === award_recommendation_id &&
              st.stage_id === stage_id
          );
          const next = {
            org_id,
            award_recommendation_id,
            rfx_id,
            stage_id,
            stage_order,
            required_role,
            role_title,
            status,
            approved_by_actor,
            approved_at,
            approved_fingerprint,
            stale_reason,
            comment,
          };
          if (existing) {
            Object.assign(existing, next);
          } else {
            store.award_approval_stages.push(next);
          }
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.award_recommendations WHERE org_id = \$1 AND rfx_id = \$2/i.test(sql)) {
          const rows = store.award_recommendations.filter(
            (a) => a.org_id === params[0] && a.rfx_id === params[1]
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (/FROM public\.award_approval_stages WHERE org_id = \$1 AND award_recommendation_id = \$2/i.test(sql)) {
          const rows = store.award_approval_stages
            .filter(
              (st) =>
                st.org_id === params[0] &&
                st.award_recommendation_id === params[1]
            )
            .sort((a, b) => Number(a.stage_order) - Number(b.stage_order));
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        // 15. audit_events
        if (/^INSERT INTO public\.audit_events/i.test(sql)) {
          const [
            id,
            org_id,
            environment_scope,
            rfx_id,
            actor_identity,
            role_context,
            category,
            action_title,
            target_entity,
            previous_value,
            new_value,
            reason_or_comment,
            is_compensating_event,
            created_at,
          ] = params;
          assertRlsWriteOrg(org_id);
          store.audit_events.unshift({
            id,
            org_id,
            environment_scope,
            rfx_id,
            actor_identity,
            role_context,
            category,
            action_title,
            target_entity,
            previous_value,
            new_value,
            reason_or_comment,
            is_compensating_event,
            created_at,
          });
          return { rows: [], rowCount: 1 };
        }
        if (/FROM public\.audit_events WHERE org_id = \$1/i.test(sql)) {
          const rows = store.audit_events.filter(
            (e) =>
              e.org_id === params[0] &&
              e.environment_scope === params[1] &&
              (!params[2] || e.rfx_id === params[2])
          );
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }

        return { rows: [], rowCount: 0 };
      },
      release: () => {
        if (!released) {
          released = true;
          this.activeCheckedOutClients--;
          this.lastReleasedClientSessionVars = { ...sessionVars };
          this.lastReleasedClientRole = activeRole;
        }
      },
    };

    return client;
  }

  public async end(): Promise<void> {
    this.ended = true;
  }

  public getTableCount(tableName: string): number {
    return (this.tables[tableName] ?? []).length;
  }
}
