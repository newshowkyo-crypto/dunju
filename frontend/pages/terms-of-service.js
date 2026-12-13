import Link from 'next/link';
import { useApp } from '../lib/store';
import { LEGAL_LINKS } from '../lib/api';

export default function TermsOfService() {
  const { t, settings, lang, settingsFailed, reloadSettings } = useApp();
  const contactEmail = String(settings?.contactEmail || '').trim();
  const updatedAt = String(settings?.termsUpdatedAt || '').trim();
  const privacy = /^https?:\/\//i.test(settings?.privacyPolicyLink || '') ? settings.privacyPolicyLink : LEGAL_LINKS.privacy;
  const external = /^https?:\/\//i.test(settings?.termsOfUsePolicyLink || '') ? settings.termsOfUsePolicyLink : '';
  const showLocal = !external && ['zh', 'zht'].includes(lang);
  return <div className="reader-page terms-page">
    <nav><Link href="/">{t('nav.home')}</Link></nav>
    <h1>{t('settings.termsOfService')}</h1>
    {settingsFailed && <p role="alert">{t('content.loadFailed')}{' '}
      <button className="reader-retry" onClick={reloadSettings}>{t('common.retry')}</button>
    </p>}
    {updatedAt && <p className="reader-meta">{updatedAt}</p>}
    {!settings && !settingsFailed ? <p role="status">{t('common.loading')}</p> : !showLocal ? <div className="reader-actions">
      <a href={external || LEGAL_LINKS.terms} className="viewer-primary">{t('settings.termsOfService')} ↗</a>
      <a href={privacy} className="viewer-secondary">{t('settings.privacyPolicy')} ↗</a>
    </div> :
      <article className="content-html" lang="zh-CN" dir="ltr">
        <p>本服务条款（“本条款”）规范您访问和使用由 <Link href="/">{typeof window !== 'undefined' ? window.location.origin : ''}</Link> 运营的 <strong>LumeDrama</strong> 网站、TikTok 小程序体验及相关服务（“本服务”）。</p>
        <p>创建账户或使用本服务，即表示您同意本条款及我们的 <a href={privacy}>隐私政策</a>。如果您不同意，请勿使用本服务。</p>

        <h2>1. 使用资格</h2>
        <p>您必须年满 13 岁（或您所在司法辖区规定的最低法定年龄）才能使用本服务。 如果您代表某个组织使用本服务，即表示您声明您有权使该组织受本条款约束。</p>

        <h2>2. 本服务</h2>
        <p>LumeDrama 提供短剧/娱乐内容、个性化推荐、账户功能、奖励及相关工具。 具体功能可能因地区、设备或平台（包括 TikTok 内）而异。我们可能随时修改、 暂停或终止本服务的任何部分。</p>

        <h2>3. 账户</h2>
        <ul>
          <li>您有责任妥善保管您的登录凭据。</li>
          <li>您对您的账户下发生的行为负责。</li>
          <li>您必须提供准确的信息，并在信息变更时及时更新。</li>
          <li>对于违反本条款或适用法律的账户，我们可能暂停或终止其使用。</li>
        </ul>

        <h2>4. 许可与可接受使用</h2>
        <p>在遵守本条款的前提下，我们授予您一项有限的、非独占的、不可转让的、可撤销的许可， 供您为个人非商业娱乐目的访问和使用本服务。</p>
        <p>您同意不从事以下行为：</p>
        <ul>
          <li>未经许可复制、传播、抓取或公开转播内容；</li>
          <li>对本服务或其安全进行逆向工程、干扰或破坏；</li>
          <li>使用机器人、作弊工具或自动化手段不公平地获取奖励或虚拟物品；</li>
          <li>上传或传播恶意软件、非法内容或侵权内容；</li>
          <li>骚扰他人或违反任何适用法律或平台政策（包括 TikTok）。</li>
        </ul>

        <h2>5. 内容与知识产权</h2>
        <p>本服务中的所有剧集、商标、标识、软件及其他素材均归 LumeDrama 或其许可方所有， 并受知识产权法保护。除上述有限许可外，未向您授予任何其他权利。</p>
        <p>如果您提交反馈或建议，即授予我们全球范围、免版税的使用许可，且我们无义务向您支付对价。</p>

        <h2>6. 虚拟物品、购买与奖励</h2>
        <p>本服务可能提供虚拟货币、会员、解锁或奖励。虚拟物品在本服务之外不具有现金价值， 不可转让（法律另有要求的除外），且可能被修改或移除。除强制性消费者法律另有规定 或我们的退款政策明确允许外，购买通常不支持退款。</p>
        <p>支付可能由第三方服务商或平台计费系统处理（如适用，包括 TikTok）。 可能适用额外的平台条款。</p>

        <h2>7. 第三方服务</h2>
        <p>本服务可能集成身份验证、数据分析、支付或 TikTok 平台能力等第三方服务。 您对这些服务的使用可能受其条款和隐私政策约束。</p>

        <h2>8. 免责声明</h2>
        <p>本服务按“现状”和“可用状态”提供，不附带任何明示或默示的保证，包括适销性、 特定用途适用性和不侵权的保证。我们不保证本服务不中断、无错误或安全。</p>

        <h2>9. 责任限制</h2>
        <p>在法律允许的最大范围内，LUMEDRAMA 及其关联方对因您使用本服务而产生的间接、附带、 特殊、后果性或惩罚性损害，以及任何利润、数据或商誉损失，不承担责任。我们就本服务 相关任何索赔承担的总责任不超过以下两者中的较高者：(a) 索赔提出前 12 个月内您为 本服务向我们支付的金额，或 (b) 50 美元。</p>

        <h2>10. 赔偿</h2>
        <p>您同意就因您滥用本服务或违反本条款而引起的索赔、损害和费用， 向 LumeDrama 及其关联方进行赔偿并使其免受损害。</p>

        <h2>11. 终止</h2>
        <p>您可以随时停止使用本服务。如果您违反本条款、造成风险或法律责任，或我们停止运营 本服务，我们可能暂停或终止您的访问。按其性质应在终止后继续有效的条款将继续有效。</p>

        <h2>12. 适用法律</h2>
        <p>本条款受本服务运营方适用的法律管辖，不适用法律冲突原则， 但您所在国家的强制性消费者保护法律另有要求的除外。</p>

        <h2>13. 条款的变更</h2>
        <p>我们可能不时更新本条款。变更发布时，我们将更新“最后更新”日期。 变更生效后继续使用本服务，即构成您对修订后条款的接受。</p>

        <h2>14. 联系方式</h2>
        {contactEmail ? (
          <p>
            关于本条款的疑问，请联系：{' '}
            <a href={`mailto:${contactEmail}`}>{contactEmail}</a>。
          </p>
        ) : (
          <p>关于本条款的疑问，请通过站内客服入口联系我们。</p>
        )}
        <p>相关文档：<a href={privacy}>隐私政策</a>。</p>
      </article>}
  </div>;
}
