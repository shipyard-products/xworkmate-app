/**
 * dsh-mcp-manager — 官方连接状态与本地六态的桥接（内部嫁接）。
 *
 * 0.3 的 `McpClientHost.mount()` 交付的连接状态句柄（current/onChange）是连接事实的
 * 第一手来源；本模块只做状态映射与条目回写，不持有池、不装配路由，也不进入包的公开导出面。
 */
import { type ServerState } from "../../../../../shared/interface.js";
import type { McpConnectionStatus } from "../../../../shared/interface.js";
import type { SchemaView } from "../../../../catalog/interface.js";
import type { ConnectionEntry, ProjectUnit } from "./type.js";
/** 官方连接状态 → 本包六态。状态句柄存在时它是第一手事实源。 */
export declare function officialServerState(status: McpConnectionStatus): ServerState;
/** 官方状态变更的落账：状态、错因、首次连上时间与 everConnected 由同一事件回写。 */
export declare function observeOfficialStatus(entry: ConnectionEntry, status: McpConnectionStatus, redact: (error: unknown) => string): void;
/** 摘除官方状态订阅；句柄保留，用于拆除后的 closure 结算检查。 */
export declare function unsubscribeStatus(entry: ConnectionEntry): void;
/** 无官方状态句柄时的注册面投影（旧宿主 / 夹具路径）。 */
export declare function projectedEntryState(unit: ProjectUnit, serverName: string, entry: ConnectionEntry, schemas: () => SchemaView): ServerState;
