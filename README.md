# 借贷本

本地化个人借贷台账系统，基于 PHP + SQLite，无需外部数据库服务。所有账目数据保存在本机 SQLite 文件中，支持同名不同联系人区分、分期还款自动核算、明细查询、CSV 导出、备份恢复与操作审计。

- **当前版本**：`v1.0.0`（见 `VERSION` 与 `lib/db.php` 的 `APP_VERSION`）
- **技术栈**：PHP 8.2+、PDO SQLite、原生 HTML/CSS/JavaScript（PHP、JS、CSS 完全分离）

## 核心功能

### 借贷登记与还款
- **新增借出 / 新增借入**：姓名输入采用 SQLite 数据库联想（↑↓ 选择、Enter 确认），无候选时按 Enter 弹出建档窗口，填写姓名与联系电话；同名不同号码可分别建档，联系电话为唯一业务键。
- **支付方式**：微信、支付宝、现金、银行卡、其他；选择「其他」时必填自定义说明（如「建行尾号 8821」），展示时统一为「其他（说明）」。
- **登记还款**：先按姓名/手机号选择联系人；该联系人仅有 1 张未结清单据时默认选中，多张时弹出选单，无未结清单据时提示。还款金额不得超过剩余余额，还款日期不得早于借款日期。
- **编辑与删除**：支持编辑单据与还款明细；删除为软删除，可在回收站恢复或彻底删除。

### 首页与查询
- 首页单列表按颜色区分借出（青绿）与借入（橙黄），同一联系人 + 同方向的多张单据按总额聚合展示；点击聚合行可查看名下全部单据。
- 金额以「分」为整数存储，页面大号突出待收/待还金额；首页与明细页均按最近资金往来日期倒序排列。
- 明细查询页：输入姓名或手机号后点「应收」/「应付」查对应方向全部账单，留空则查该方向全部；支持单据明细/还款流水切换与分页。
- **CSV 导出**：按当前查询条件全量导出（不受分页限制），支持 `loans` / `repayments` / `all` 三种范围，带 UTF-8 BOM、合计行与公式注入防护。

### 管理与安全
- **访问口令**：首次打开页面设置口令（6 位以上），口令哈希存 `data/auth.json`，连续 5 次输错锁定 60 秒；全部页面与 API 均受鉴权保护。
- **Web 防护**：`.htaccess`、`nginx.htaccess`、`data/.htaccess`、`data/index.php` 阻断 `data/` 与 `.db` 文件直访；CSRF token、PDO 预处理、事务 `BEGIN IMMEDIATE` 全量覆盖。
- **备份与恢复**：`VACUUM INTO` 生成一致性快照，支持创建、列表、下载、从快照恢复与上传恢复，恢复前自动生成安全快照。
- **联系人管理**：可编辑姓名与联系电话，有关联单据时禁止删除；联系电话支持手机号、座机、短号与境外号码（E.164 / `00` 前缀）。
- **支付方式统计**：按基础方式与「其他」细分统计借出、借入、回款、还款，以及流入、流出与净额。
- **操作审计**：`audit_logs` 表记录登录、增删改、备份恢复、回收站与导出等全部写操作。

## 环境要求

- PHP 8.2 及以上，需启用 `pdo_sqlite`、`mbstring` 扩展
- Web 服务器：Apache 或 Nginx（PHP 内置服务器亦可用于本机验证）
- 浏览器：支持现代 ES6 语法

## 部署步骤

1. 将代码部署到 Web 根目录，确保 PHP 进程对目录具备写权限（首次访问会自动创建 `data/jiedai.db` 并初始化表结构、视图与旧库迁移）。
2. 确认 `data/` 目录访问拒绝规则生效：
   - Apache：启用 `.htaccess` 与 `data/.htaccess`（需 `AllowOverride All`）；
   - Nginx：将 `nginx.htaccess` 中的拒绝规则并入站点配置并重载 Nginx。
3. 浏览器访问 `index.php`，首次进入「设置访问口令」界面，设置后即可使用。
4. 建议定期通过「管理 → 备份与恢复」生成快照并离线保管。

> **隐私提示**：真实账目、口令哈希与备份文件均位于 `data/` 目录，已加入 `.gitignore`，不会随代码提交或推送至公开仓库。

## 目录结构

```
.
├── VERSION                 # 版本号
├── index.php               # 首页
├── search.php              # 明细查询页
├── favicon.ico             # 站点图标
├── .htaccess               # Apache 根目录防护
├── nginx.htaccess          # Nginx 防护规则参考
├── api/                    # JSON 接口（鉴权 + CSRF）
│   ├── auth.php            # 口令设置/登录/退出
│   ├── loans.php           # 单据、还款、首页汇总与分组
│   ├── contacts.php        # 联系人联想与增删改
│   ├── search.php          # 明细查询与 CSV 导出
│   ├── stats.php           # 支付方式收支统计
│   ├── backup.php          # 快照、下载、恢复
│   ├── trash.php           # 回收站恢复与彻底删除
│   └── audit.php           # 操作日志
├── lib/
│   ├── db.php              # PDO、建库建表、迁移、校验工具、APP_VERSION
│   └── auth.php            # 口令哈希、会话与鉴权
├── assets/
│   ├── css/                # app / auth / manage / search 样式
│   ├── js/                 # app / auth / manage / search 脚本
│   └── img/logo.png        # 顶栏与登录页品牌图标
├── data/                   # 运行时数据目录（不纳入版本控制）
│   ├── .htaccess           # 拒绝 Web 直访
│   └── index.php           # 拒绝 Web 直访
└── 借贷本开发方案.txt       # 原始需求方案
```

## 数据模型

| 对象 | 说明 |
|---|---|
| `contacts` | 联系人主档；`phone_norm` 为规范化联系电话并设 `UNIQUE`，姓名允许重复 |
| `loans` | 借贷主单；`direction`（`OUT` 借出 / `IN` 借入）、`amount_cents` 整数分、`pay_method` + `pay_method_note`、`deleted_at` 软删除 |
| `repayments` | 还款明细；关联 `loans`，`amount_cents`、`repay_date`、`pay_method` + `pay_method_note`、`deleted_at` 软删除 |
| `loan_summary` | 视图，实时聚合 `paid_cents`、`balance_cents`、`calc_status`、`due_status`、`due_days`、`last_activity_date` |
| `audit_logs` | 写操作审计日志 |

## 交互约定

- 所有提示与确认均使用自定义 DOM 弹窗，不使用系统 `alert/confirm/prompt`。
- 表单打开时光标聚焦第一个输入框，Enter 按字段顺序向下流转，最后聚焦保存按钮；输入「其他」支付方式时说明框自动进入回车链。
- 姓名联想仅查询本地 SQLite `contacts` 表，不使用 `localStorage` / `indexedDB`。

## 版本记录

- **v1.0.0**：首个正式版本。包含借贷登记、联系人联想建档、分期还款核算、首页聚合、明细查询与 CSV 导出、支付方式与统计、访问口令、数据防护、备份恢复、回收站、联系人维护、分页、服务端到期状态与操作审计。
