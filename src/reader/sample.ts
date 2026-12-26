export const SAMPLE_MD = `# 读书摘记

> 把散落的纸页，收成一册。 —— 这本摘记写在某个安静的下午。

## 一、Quire 是什么

**Quire** 是 Windows 上的只读文档查看器：一个窗口，安静地读完 PDF、Word、PPT、Excel、Markdown 和纯文本。

- 不需要登录，不联网
- 不会改动你的任何文件
- 只读打开，关掉就走

## 二、支持的格式

| 格式 | 扩展名 | 说明 |
| ---- | ------ | ---- |
| PDF | \`.pdf\` | 内置渲染，按页懒加载 |
| Word | \`.docx\` | 连续滚动阅读 |
| PPT | \`.pptx\` | 逐页幻灯片 |
| Excel | \`.xlsx\` | 表格查看 |
| Markdown | \`.md\` | 渲染 + 大纲 |
| 纯文本 | \`.txt\` | 原样呈现 |

## 三、一段样例代码

\`\`\`rust
fn main() {
    let pages = quire_pdf::page_count(&bytes).unwrap_or(0);
    println!("这份 PDF 一共有 {pages} 页");
}
\`\`\`

## 四、待办

1. [x] 四步设置引导
2. [x] 注册为 Windows 默认应用
3. [ ] 把这份摘记换成你真正想读的书

好了，读到这里，就去拖一份真正的文档进来吧。
`;  

export const SAMPLE_NAME = "读书摘记.md";