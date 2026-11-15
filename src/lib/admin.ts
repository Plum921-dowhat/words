// 系统级资源的管理员判定：允许管理词库等系统级内容的用户邮箱清单，
// 由 ADMIN_EMAILS 环境变量配置（逗号分隔）。未配置时任何人都无管理权限。
export function isAdminEmail(email?: string | null): boolean {
  const admins = (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return !!email && admins.includes(email.toLowerCase());
}
