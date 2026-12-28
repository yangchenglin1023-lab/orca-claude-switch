// 设置: the options every switch follows, and the one-time import from the standalone app.
import { html, patch, text } from '../dom.ts'
import { icon } from '../icons.ts'
import type { Store } from '../store.ts'
import { badge, ref, toggle } from './parts.ts'

export function mountSettings(root: HTMLElement, store: Store): () => void {
  root.innerHTML = `
    <div class="section" data-ref="alerts"></div>
    <div class="card" data-ref="options"></div>
    <div class="card" data-ref="storage"></div>
    <div class="card" data-ref="legacy"></div>
    <div class="card" data-ref="about"></div>`
  const alerts = ref(root, 'alerts')
  const options = ref(root, 'options')
  const storage = ref(root, 'storage')
  const legacy = ref(root, 'legacy')
  const about = ref(root, 'about')

  return () => {
    const { S } = store
    const view = S.view
    const opts = view?.options
    const missingSsh = view?.capabilities.ssh === false
    const noKeyStore = view?.secretsProtection === 'unavailable'
    patch(
      alerts,
      (missingSsh
        ? html`<div class="banner is-danger">${icon('alert')}<div class="banner-body"><div class="banner-title">没有找到 ssh</div><div class="banner-text">请启用 Windows 的 OpenSSH 客户端，否则无法连接远程节点。</div></div></div>`
        : '') +
        (noKeyStore
          ? text(html`<div class="banner is-danger">${icon('alert')}<div class="banner-body"><div class="banner-title">无法保存 API Key</div><div class="banner-text">这台电脑没有可用的系统密钥库，模板的密钥无法保存，也无法切换。</div></div></div>`)
          : '')
    )

    patch(
      options,
      opts
        ? html`<div class="card-title">切换选项</div>
            <div class="option" style="border:0;padding:0;background:none">
              ${toggle(opts.preserveRemote, 'toggle-option-preserve', '默认保留节点上的其他设置')}
              <div class="option-text">
                <div class="option-title">默认保留节点上的其他设置</div>
                <div class="option-hint">只替换模型、Base URL、凭据等受管字段；关闭则用模板完整覆盖 settings.json。</div>
              </div>
            </div>
            <div class="field" style="margin-top:12px">
              <label>并行节点数</label>
              <div class="range">
                <input type="range" min="1" max="16" step="1" value="${opts.concurrency}" data-range="concurrency" aria-label="并行节点数" />
                <output>${opts.concurrency}</output>
              </div>
            </div>
            <div class="field" style="margin-top:10px">
              <label>单节点超时（秒）</label>
              <div class="range">
                <input type="range" min="10" max="600" step="10" value="${opts.timeoutSeconds}" data-range="timeoutSeconds" aria-label="单节点超时" />
                <output>${opts.timeoutSeconds}</output>
              </div>
            </div>`
        : ''
    )

    patch(
      storage,
      html`<div class="card-title">密钥与连接</div>
        <div class="card-desc">API Key 存在插件的加密密钥库里，不会写进配置、界面或日志。</div>
        <dl class="kv">
          <dt>密钥库</dt>
          <dd>${view?.secretsProtection === 'os-keyring' ? badge('系统密钥库', 'success') : view?.secretsProtection === 'unavailable' ? badge('不可用', 'danger') : badge('未知', 'neutral')}</dd>
          <dt>ssh</dt>
          <dd>${missingSsh ? badge('未找到', 'danger') : badge('已找到', 'success')}</dd>
          <dt>Orca 命令行</dt>
          <dd>${view?.capabilities.orcaCli === false ? badge('未找到', 'warning') : badge('已找到', 'success')}</dd>
        </dl>`
    )

    const found = S.legacy
    patch(
      legacy,
      html`<div class="card-title">从 ClaudeRemoteSwitch 导入</div>
        <div class="card-desc">把独立版里的节点、模板和密钥搬进来；原有的软件和文件不受影响，已有的同名项不会被覆盖。</div>
        <div class="row-gap">
          <button type="button" class="btn is-sm is-ghost" data-act="check-legacy" ${S.working ? 'disabled' : ''}>${icon('search')} 检查现有配置</button>
        </div>
        ${found
          ? found.found
            ? html`<div class="section" style="margin-top:12px">
                <div>
                  ${found.nodes.length} 个节点、${found.profiles.length} 个模板${found.keyStore ? '；另有密钥库文件（未读取）' : '；没有密钥库文件'}
                </div>
                <div class="field-hint">
                  ${found.nodes.join('、')}${found.profiles.length > 0 ? `；模板：${found.profiles.map((profile) => profile.name).join('、')}` : ''}
                </div>
                <div class="option" style="padding:8px 10px">
                  ${found.keyStore ? toggle(S.withSecrets, 'toggle-with-secrets', '同时迁移 API Key') : ''}
                  <div class="option-text">
                    <div class="option-title">同时迁移 API Key</div>
                    <div class="option-hint">
                      ${found.keyStore
                        ? '勾选并点“导入”后，才会用 Windows DPAPI 解密独立版的密钥库（secrets.dpapi），把密钥转存到本插件的加密密钥库；密钥不会显示，也不会写进配置。'
                        : '没有找到独立版的密钥库文件，这一项不可用。'}
                    </div>
                  </div>
                </div>
                <div class="row-gap">
                  <button type="button" class="btn is-sm is-primary" data-act="import-legacy" ${S.importing ? 'disabled' : ''}>
                    ${icon('download')} ${S.importing ? '正在导入…' : '导入'}
                  </button>
                </div>
              </div>`
            : html`<div class="field-hint" style="margin-top:10px">没有找到独立版的配置：${found.path}</div>`
          : ''}`
    )

    patch(
      about,
      html`<div class="card-title">工作方式</div>
        <div class="card-desc">
          切换时，插件用本机的 ssh 把一段 Python 脚本送到节点上执行（需要 python3 或 python），脚本负责备份、合并和原子写入；本机节点直接在插件内完成同样的事。API Key 只走 SSH 的标准输入，不出现在命令行、日志或界面里。远端节点沿用 ~/.ssh/config 和已授权的主机密钥；首次连接会记录主机密钥，之后密钥变化会被拒绝。
        </div>`
    )
  }
}
