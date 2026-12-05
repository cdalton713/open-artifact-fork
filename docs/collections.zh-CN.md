# 合集

**合集**是放在一个名字下的几个作品：一个有顺序的列表，需要的话可以分节。分享出去就是一条链接：打开的人在那里浏览它的各个作品。合集由这台电脑保存（`<home>/collections.json`），不在任何作品的文件夹里，所以一个作品可以在几个合集里，也仍然可以单独分享。作品自己的链接不会显示它所在的合集。

分享的规则和单个作品一样（[把作品分享到网上](sharing.zh-CN.md)）：只有你能分享，而且站点要支持合集（`site status <site>` 会说明）。

## 建立和维护

```bash
open-artifacts collection create "<标题>" [<作品>…]                     # 由这些作品组成的合集
open-artifacts collection create "<标题>" --project [<目录>]            # 来自一个项目：它的全部作品
open-artifacts collection create "<标题>" --session <id> --harness <应用>   # 来自一个 agent 会话的作品
open-artifacts collection list [--artifact <id>]                        # 你的合集（或包含某个作品的合集）
open-artifacts collection show <id>                                     # 它的作品、分享在哪里、有什么在等待
open-artifacts collection add <id> <作品>… [--section <名称>]
open-artifacts collection remove | hide | unhide | dismiss <id> <作品>…
open-artifacts collection follow <id> off|suggest|auto
open-artifacts collection delete <id>
```

- 从项目或会话建立的合集会**跟随**它。那里有新作品时会被推荐（`suggest`，默认）：`collection show` 把它列为等待加入，你 `add` 之后才加进来（`dismiss` 表示不要它）。`auto` 自动加入，并发送到合集已分享的地方；`off` 两样都不做。
- `hide` 让作品留在这里的合集中，但从下次发送起不出现在任何分享出去的副本里。
- 作品按显示的顺序列出：先是第一节之前的，再按顺序是每一节的。（在首页）给一节改名时，其中的作品仍留在这一节里。
- `delete` 在这里忘掉这个合集；它的作品都还在。合集还在分享时会被拒绝：先停止分享。
- 一个合集最多 500 个作品。

## 分享

```bash
open-artifacts collection share <id> [--site <site>] [--sync snapshot|live] [--access link|restricted|public] [--role viewer|commenter|editor]
open-artifacts collection share <id> --site <site> --auto on|off              # 已分享的快照合集：只改这一项
open-artifacts collection share <id> --update [--site <site>]                  # 同时发出作品里改过的内容
open-artifacts collection share <id> --status [--fresh]
open-artifacts collection share <id> --stop [--site <site>]
```

发送任何东西之前，命令会说明将发生什么并询问你（`--yes` 替你回答）。和单个作品一样有两种方式；一个合集在一个站点上只以一种方式分享。

- **快照**（`--sync snapshot`，在分享服务上）。每个作品作为快照发出：已经分享在那里的照原样使用，其余的上传，不带自己的链接。任何拿到合集链接的人都能打开其中每一个。`--auto on` 让为它上传的作品在改动后自动更新；`--no-copy` 让这次上传的作品不能被复制。`--update` 为每个比别人看到的版本更新过的作品发一个新版本。
- **开着自动更新**（`--auto on`）时，你对合集的改动也会在大约半分钟后自动发过去：你加入（或重新显示）的作品会上传并列入，移出或隐藏的作品离开列表，新的标题、顺序和分节也会发出。agent 加的作品仍然等你加入；你加入之后它就会发过去。发送失败时（分享到网上被关闭、账号的分享数量到了上限、服务拒收某个作品），`--status` 会说明，别的什么都不变。没开自动更新时，在你再次分享（`--update`）之前什么都不发送：`--status` 和首页会说明分享出去的副本已经落后。
- **实时作品**（`--sync live`，在实时作品支持合集的站点上；没给 `--sync` 时用站点提供的第一种）。合集成为站点自己的合集，id 不变，里面是站点上的实时作品：还没在那里实时分享的作品会先发布（站点上的副本成为原件，文件夹成为工作副本），和单独实时分享它一样。谁能打开由站点决定：`--access` 和 `--role` 在第一次分享时设置，之后在站点允许这台电脑时由分享面板修改（否则到站点上改；站点提供这项功能之前连上的电脑要运行 `open-artifacts site login <site>` 重新连接）。`--auto` 和 `--copy` 不适用。

`--status` 列出每一个没发出去的作品和原因。`--stop` 撤下合集的链接。其中的作品保持原样：单独分享的作品、实时发布的作品，各自的分享都还在。

你在站点上的方案不包含实时作品时，站点会返回 `upgrade_required` 和它的地址；命令会说明，什么也不发送。

## 在作品的分享面板里

- 卡片下面的**添加到合集…**列出你的合集，作品所在的合集是勾选的；勾选就加入，取消勾选就移出。**新建合集…**会新建一个包含它的合集。已分享的合集会说明这个作品在里面是否已经分享，还是等合集下次发送时才过去（手动加入的作品要等那次发送；合集开着自动更新分享时，它会自动发过去）。
- 快照所在的合集分享在某个站点上时，它的卡片会写**在“<合集>”中**（以及另外还有几个），点开就是首页上的这个合集。**独立链接**开关给它一个自己的链接，或者把这个链接撤掉（关掉后只能从所在的合集打开；`visibility: collection`）。
- 停止分享这样的快照时会问：**全部停止**（它的链接，以及它在这些合集里的位置）还是**保留在合集中**（只撤掉它自己的链接）。

## 只有你能分享

分享合集、修改分享方式、停止分享、`follow auto` 和删除已分享的合集都由你来做：和分享作品一样，在 agent 的会话里会被拒绝。agent 可以新建合集，也可以修改没有分享到任何地方的合集；它往已分享的合集里加的东西会列在推荐里，等你加入。
