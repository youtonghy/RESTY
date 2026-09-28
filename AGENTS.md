# AGENTS

- 沟通与说明使用简体中文；代码、变量、文件名保持英文。
- 保持代码模块化，优先拆分组件、hooks 与服务层，便于后期增减功能。
- 所有界面文案使用 i18n 管理，新增文案时同步补充 `src/i18n` 资源。
- 使用 Context7 获取最新规范或示例后再实施改动。
- 每完成一项任务后自动创建一次 Git commit，并保持提交信息清晰, 使用简体中文。
- 每项任务结束前运行 `cargo check`，确保无报错。
- 编写单元测试，确保每次修改后对应文件的测试通过。
- /src-tauri 是Rust工程目录.
- 提交的时候只使用系统用户名, 不要加agent的名字

## Worktree 工作流

- 简单修正（typo、单行修改、小配置调整等）直接在当前工作区完成。
- 复杂任务（新功能、跨模块改动、重构等）一律在 git worktree 中完成：
  1. 创建：`git worktree add ../RESTY-<task-slug> -b worktree/<task-slug>`（基于当前分支）。
  2. 在 worktree 目录内完成开发、`cargo check`、测试与 commit。
  3. Handoff：回到主仓库，将该分支合并（merge 或 cherry-pick）回当前分支，处理冲突并重新验证。
  4. 清理：`git worktree remove ../RESTY-<task-slug>`；确认已合并后删除临时分支 `git branch -d worktree/<task-slug>`。
