import type { CatalogProvider, useModelCatalogs } from "../modelCatalog";
import { availableCliUpdate, CLI_NAMES, type CliVersionChecks } from "../cliUpdates";

type PerCli = Partial<Record<CatalogProvider, string>>;

/** Codex·Claude Code 를 버튼 한 번으로 업데이트하는 설정 카드. 새 버전 안내만 자동이고 설치는 버튼으로만 한다. */
export default function CliUpdateCard({ refreshing, errors, results, catalogs, checks, onUpdate }: {
  refreshing: boolean;
  errors: PerCli;
  results: PerCli;
  catalogs: ReturnType<typeof useModelCatalogs>;
  checks: CliVersionChecks;
  onUpdate: () => void;
}) {
  const providers = ["codex", "claude"] as const;
  const hasUpdate = providers.some((provider) => availableCliUpdate(checks[provider]));
  return (
    <div className={`cli-update${hasUpdate ? " has-update" : ""}`}>
      <div className="cli-update__head">
        <div className="settings-row-title">CLI 및 모델 목록</div>
        {hasUpdate && !refreshing && <span className="cli-update__badge">새 버전 있음</span>}
        <button type="button" className="settings-btn settings-btn-primary cli-update__btn"
          disabled={refreshing} aria-busy={refreshing} onClick={onUpdate}>
          {refreshing && <span className="cli-update__spin" aria-hidden="true" />}
          {refreshing ? "업데이트 중…" : "지금 업데이트"}
        </button>
      </div>
      <ul className="cli-update__list" role="status">
        {providers.map((provider) => {
          const update = availableCliUpdate(checks[provider]);
          const catalog = catalogs[provider];
          const version = checks[provider]?.current ?? catalog?.version;
          const error = errors[provider];
          const result = results[provider];
          return (
            <li key={provider} className={error ? "is-error" : result ? "is-done" : update ? "is-new" : undefined}>
              {error ? `${CLI_NAMES[provider]} · ${error} 기존 버전과 목록을 계속 사용합니다.`
                : result ? `${result}${catalog ? ` · 모델 ${catalog.models.length}개` : ""}`
                : update ? `${CLI_NAMES[provider]} · 새 버전 있음 (${update.from} → ${update.to})`
                : version ? `${CLI_NAMES[provider]} ${version}${catalog ? ` · 모델 ${catalog.models.length}개` : ""}`
                : `${CLI_NAMES[provider]} · 아직 확인하지 않았습니다`}
            </li>
          );
        })}
      </ul>
      <div className="settings-row-desc">Codex와 Claude Code를 함께 업데이트합니다. 새 버전은 하루 한 번 확인하고, 설치는 버튼을 누를 때만 합니다. 다음 대화 요청부터 적용됩니다.</div>
    </div>
  );
}
