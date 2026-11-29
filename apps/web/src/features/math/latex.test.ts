import { describe, expect, it } from "vitest";
import { compileTypst, hasTypst } from "~/testing/typstCli";
import { convertLatexText, detectLatex, latexMathToTypst, mathSegments, unwrapMath } from "./latex";

/** Formulas people actually paste: textbooks, papers, Wikipedia, ChatGPT answers. */
export const CORPUS: string[] = [
  String.raw`\frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`,
  String.raw`e^{i\pi} + 1 = 0`,
  String.raw`\sum_{k=1}^{n} k = \frac{n(n+1)}{2}`,
  String.raw`\int_{-\infty}^{\infty} e^{-x^2} \, dx = \sqrt{\pi}`,
  String.raw`\lim_{x \to 0} \frac{\sin x}{x} = 1`,
  String.raw`\nabla \cdot \mathbf{E} = \frac{\rho}{\varepsilon_0}`,
  String.raw`\mathbb{R}^n \subseteq \mathbb{C}^n`,
  String.raw`\forall \epsilon > 0 \; \exists \delta > 0 : |x - a| < \delta \Rightarrow |f(x) - f(a)| < \epsilon`,
  String.raw`\begin{pmatrix} a & b \\ c & d \end{pmatrix}^{-1} = \frac{1}{ad - bc} \begin{pmatrix} d & -b \\ -c & a \end{pmatrix}`,
  String.raw`\begin{bmatrix} 1 & 0 & 0 \\ 0 & 1 & 0 \\ 0 & 0 & 1 \end{bmatrix}`,
  String.raw`\det \begin{vmatrix} a & b \\ c & d \end{vmatrix} = ad - bc`,
  String.raw`f(x) = \begin{cases} x^2 & \text{if } x \ge 0 \\ -x & \text{otherwise} \end{cases}`,
  String.raw`\binom{n}{k} = \frac{n!}{k!(n-k)!}`,
  String.raw`\hat{\theta} = \arg\max_{\theta} \mathcal{L}(\theta)`,
  String.raw`\vec{F} = m \vec{a}`,
  String.raw`\overline{z_1 z_2} = \overline{z_1} \, \overline{z_2}`,
  String.raw`\left( \sum_{i=1}^n x_i y_i \right)^2 \le \left( \sum_{i=1}^n x_i^2 \right) \left( \sum_{i=1}^n y_i^2 \right)`,
  String.raw`\| x + y \| \leq \| x \| + \| y \|`,
  String.raw`\oint_{\partial \Sigma} \mathbf{B} \cdot d\mathbf{l} = \mu_0 \iint_{\Sigma} \mathbf{J} \cdot d\mathbf{S}`,
  String.raw`\frac{\partial^2 u}{\partial t^2} = c^2 \nabla^2 u`,
  String.raw`P(A \mid B) = \frac{P(B \mid A) P(A)}{P(B)}`,
  String.raw`\mathcal{N}(\mu, \sigma^2)`,
  String.raw`\operatorname{Var}(X) = \mathbb{E}[X^2] - \mathbb{E}[X]^2`,
  String.raw`x_{n+1} = x_n - \frac{f(x_n)}{f'(x_n)}`,
  String.raw`\prod_{p \text{ prime}} \frac{1}{1 - p^{-s}} = \sum_{n=1}^{\infty} \frac{1}{n^s}`,
  String.raw`a \equiv b \pmod{m}`,
  String.raw`\lfloor x \rfloor \le x < \lfloor x \rfloor + 1`,
  String.raw`\sqrt[3]{x^3 + y^3}`,
  String.raw`A \cup B = \{ x : x \in A \lor x \in B \}`,
  String.raw`\underbrace{1 + 1 + \cdots + 1}_{n \text{ times}} = n`,
  String.raw`\overbrace{a + b}^{\text{sum}}`,
  String.raw`\langle \psi | \hat{H} | \psi \rangle`,
  String.raw`\alpha, \beta, \gamma, \Gamma, \Delta, \Omega`,
  String.raw`\mathrm{d}x \wedge \mathrm{d}y`,
  String.raw`\tilde{x} \approx \bar{x} \neq \dot{x}`,
  String.raw`\displaystyle \sum_{n=0}^\infty \frac{x^n}{n!}`,
  String.raw`\begin{align} a &= b + c \\ d &= e + f \end{align}`,
  String.raw`\begin{align*} (a+b)^2 &= a^2 + 2ab + b^2 \\ &\ge 4ab \end{align*}`,
  String.raw`\begin{equation} E = mc^2 \label{eq:energy} \end{equation}`,
  String.raw`\begin{gather} x = 1 \\ y = 2 \end{gather}`,
  String.raw`\mathfrak{g} \otimes \mathfrak{h} \to \mathfrak{gl}(V)`,
  String.raw`\text{softmax}(z)_i = \frac{e^{z_i}}{\sum_{j} e^{z_j}}`,
  String.raw`\mathbf{x}^\top A \mathbf{x} > 0`,
  String.raw`f \colon X \to Y, \quad x \mapsto f(x)`,
];

describe("detection", () => {
  it("recognises delimited and bare LaTeX", () => {
    expect(detectLatex(String.raw`$\frac{a}{b}$`)).toMatchObject({ kind: "math", display: false });
    expect(detectLatex(String.raw`$$\int_0^1 x\,dx$$`)).toMatchObject({ kind: "math", display: true });
    expect(detectLatex(String.raw`\[ a^2 + b^2 = c^2 \]`)).toMatchObject({ kind: "math", display: true });
    expect(detectLatex(String.raw`\begin{align} a &= b \end{align}`)).toMatchObject({ kind: "math", display: true });
    expect(detectLatex(String.raw`\alpha + \beta`)).toMatchObject({ kind: "math" });
    expect(detectLatex(String.raw`Let $\alpha$ be a root of $x^2 - 2$.`)).toMatchObject({ kind: "prose", segments: 2 });
  });
  it("never claims Typst, code or ordinary prose", () => {
    expect(detectLatex("#set page(margin: 2cm)\n= Intro")).toBeNull();
    expect(detectLatex("$ frac(a, b) $")).toBeNull();
    expect(detectLatex("It costs $5 and $10 later.")).toBeNull();
    expect(detectLatex("const x = a_b + c;")).toBeNull();
    expect(detectLatex("Just some words about a proof.")).toBeNull();
    expect(detectLatex("C:\\Users\\me\\file.txt")).toBeNull();
  });
  it("splits segments and unwraps", () => {
    expect(mathSegments(String.raw`a $x$ b \(y\) c $$z$$`).map((s) => s.body)).toEqual(["x", "y", "z"]);
    expect(unwrapMath(String.raw`\begin{equation*}x\end{equation*}`)).toMatchObject({ body: "x", display: true });
  });
});

describe("conversion", () => {
  it("keeps alignment, line breaks and labels", async () => {
    const r = await convertLatexText(String.raw`\begin{align} a &= b \\ c &= d \label{eq:x} \end{align}`);
    expect(r.typst).toBe("$\n  a &= b \\\n  c &= d\n$ <eq:x>");
    expect((await convertLatexText(String.raw`$\alpha^2$`)).typst).toBe("$alpha^2$");
  });
  it("converts math inside prose and common text macros", async () => {
    const r = await convertLatexText(String.raw`By \cite{knuth}, \emph{every} $\alpha \in \mathbb{R}$ works (see \ref{eq:1}).`);
    expect(r.typst).toBe("By @knuth, _every_ $alpha in RR$ works (see @eq:1).");
    expect(r.converted).toBe(1);
  });
  it("body conversion for the equation dialog", async () => {
    expect((await latexMathToTypst(String.raw`\frac{1}{2}`)).typst).toBe("1/2");
  });
});

describe.skipIf(!hasTypst)("corpus compiles with the pinned Typst", () => {
  it(`converts and compiles ${CORPUS.length} formulas`, async () => {
    const failures: string[] = [];
    for (const tex of CORPUS) {
      const r = await convertLatexText(`$$${tex}$$`);
      const res = compileTypst(`#set page(width: 16cm, height: auto)\n${r.typst}\n`);
      if (!r.converted || !res.ok) failures.push(`${tex}\n  → ${r.typst}\n  ${res.diagnostics.map((d) => d.message).join("; ")}`);
    }
    const rate = (CORPUS.length - failures.length) / CORPUS.length;
    console.info(`LaTeX corpus: ${CORPUS.length - failures.length}/${CORPUS.length} compile (${(rate * 100).toFixed(1)}%)${failures.length ? `\n${failures.join("\n")}` : ""}`);
    expect(CORPUS.length).toBeGreaterThanOrEqual(30);
    expect(rate).toBeGreaterThanOrEqual(0.9);
  }, 120_000);
});
