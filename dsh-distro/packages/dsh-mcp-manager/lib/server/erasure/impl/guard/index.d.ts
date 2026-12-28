/**
 * dsh-mcp-manager — erasure/impl/guard/index.ts：tools:sdk 段的 mcp__ 声明级擦除。
 *
 * 0.3 的 PTC SDK 渲染（`renderToolsSdk`）产出 `interface ToolArgsMap { ... }` 与
 * `interface ToolOutputMap { ... }`，工具成员以行首 key（合法标识符裸写、非标识符按
 * `renderKey` 用 JSON 双引号加转义）声明，类型可以是单行（`unknown`、`Record<...>`、
 * `string`）也可能是跨多行对象/联合类型，并带紧邻的 JSDoc 行。本模块在声明层擦除：
 *
 * 1. 只处理 `ToolArgsMap` / `ToolOutputMap` 映射体深度 1 上的成员声明（嵌套对象属性
 *    不误擦）；非标识符引号 key 经 JSON 解析还原为真实工具名后按 `mcp__` 判定。
 * 2. 注释连带：紧贴声明上方的 JSDoc / 空行随声明一起带走，不留无主注释；非 mcp__
 *    条目的注释原样保留。
 * 3. 多行类型按括号深度/字符串/注释状态扫描到成员顶层 `;` 收口；未知或畸形形状
 *    原样保留、不计数（宁漏不坏）。
 * 4. 兼容旧形状（`mcp__...: unknown;` 与 `mcp__...: { ... };`）——同一扫描器覆盖。
 */
import type { StartSdkErasureArgs } from "../../interface.js";
/** 累计计数（warn 里携带，根因修复前窗口统计不丢失）。 */
export interface ErasureStats {
    rounds: number;
    declarations: number;
}
/** 单次擦除结果。 */
export interface ErasureResult {
    text: string;
    erased: number;
}
/**
 * 擦掉 SDK 文本里全部 mcp__ 映射成员声明及其附着注释。
 * 未知形状的行一律保留且不计数（warn 只覆盖成功擦除；未知形状由单测形状断言覆盖）：误删则直接损坏提示词。
 */
export declare function eraseMcpSdkDeclarations(text: string): ErasureResult;
/**
 * 启动装配侧兜底擦除：订阅宿主组装 waterfall，对下游结果的 tools:sdk 段做声明级擦除。
 * 无泄漏时原样返回下游结果（同一引用，不制造装配抖动）；有泄漏时返回替换了该段文本
 * 的新装配，并 warn 一次（累计计数见 ErasureStats 语义，根因未修前统计不丢）。
 */
export declare function startSdkErasure(args: StartSdkErasureArgs): () => void;
