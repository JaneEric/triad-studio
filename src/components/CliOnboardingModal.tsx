import { t } from "../i18n";
import { Icon, Modal } from "../ui";
import { CliLinkList, type CliLinks } from "./CliLinkList";

interface Props {
  links: CliLinks;
  onClose: () => void;
}

export function CliOnboardingModal({ links, onClose }: Props) {
  const linked = links.data?.clis.some(cli => cli.linked);
  return <Modal open className="sp-cli-onboarding" title={t("连接本地 CLI")} onClose={onClose}
    description={t("选择要 Link 的工具。在终端登录后，重新扫描即可更新状态。")}
    footer={<>
      <p><Icon name="lock" size="sm" />{t("Studio 只在本机调用 CLI，无需 API Key。模型请求由各 CLI 发送。")}</p>
      <button type="button" className="sp-btn-ink" onClick={onClose}>{linked ? t("完成") : t("暂时跳过")}</button>
    </>}>
    <CliLinkList links={links} />
  </Modal>;
}
