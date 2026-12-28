/**
 * dsh-mcp-manager — 远端服务器装载与结算（内部实现）。
 *
 * 从 runtime/middleware.ts 拆出：中间层池只保留类与单元生命周期，装载窗口、官方状态
 * 订阅与目录投影在这里闭环。模块函数而非类成员——类成员会进入 .d.ts 声明块，破坏导出面
 * 零 diff。
 */
import type { ServerConfig } from "../../../../config/interface.js";
import type { SchemaView } from "../../../../catalog/interface.js";
import type { MiddlewareHost } from "../../deps.js";
import type { ConnectionEntry, ProjectUnit } from "./type.js";
/** 远端装载的宿主能力面（调用点在类内现造闭包，私有读口不出类）。 */
export interface MountRemoteFaces {
    host: MiddlewareHost;
    registeredSchemas(): SchemaView;
    registeredToolMeta(id: string): Map<string, {
        description?: unknown;
    }>;
    redact(error: unknown): string;
    /** 记账：该 id 由本插件装载，模型可见面与直呼守卫只处理这些 id。 */
    ownServer(id: string): void;
}
/**
 * 远端装载与结算：回答「远端服务器怎么挂上并落定？」——让位校验 + 占位 entry +
 * mountServer（含六态窗口 onState）+ 代际守卫 + settled/failed/discarded 结算；
 * 状态短路、旧代际拆除与配置加载在 connectInternal 主路（不同问题）。
 *
 * 模块函数而非私有方法：类成员会进入 .d.ts 声明块（导出面快照按块比对），
 * 纯内部分拆放模块级才能让导出面零 diff。
 * @param entry 装载前在册的旧条目（让位校验用；让位即静默返回）。
 */
export declare function mountRemoteServer(unit: ProjectUnit, root: string, serverName: string, server: ServerConfig, entry: ConnectionEntry | undefined, faces: MountRemoteFaces): Promise<void>;
/**
 * connected 结算的副作用：注册面 → 目录投影 + B 层摘要缓存 + info 日志。
 * 与 failed 分支同为「结算副作用」但成因与产出不同，故各自成函数。
 *
 * 模块函数而非私有方法：理由同 mountRemoteServer（导出面零 diff）。
 */
export declare function projectConnectedCatalog(root: string, serverName: string, id: string, faces: MountRemoteFaces): Promise<void>;
/** 条目是否仍由本代际持有（未被拆除、未被同名新代际顶替）。 */
export declare function ownsMount(unit: ProjectUnit, name: string, entry: ConnectionEntry): boolean;
