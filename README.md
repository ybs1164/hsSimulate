# hs / simulate

Haskell 코드의 구조·함수 관계·계산 과정과 오류를 그래프로 보고, 그래프를 고쳐 코드를 다시 쓰는 Vite 기반 웹 앱입니다.

화면은 하나의 작업 공간입니다. 왼쪽의 **Haskell 코드가 유일한 원본**이고, 가운데 그래프는 그 코드에서 만들어지며, 그래프를 고치면 코드가 다시 쓰입니다. 오른쪽은 속성(Inspector)입니다. 실행은 브라우저의 Graph JS 실행기가 별도 Worker에서 하며 GHC를 호출하지 않습니다. Haskell 2010 대부분(레이아웃, 가드·where·let·case·do·λ·섹션·리스트 내포·범위, 튜플, data/newtype/레코드/type/class/instance·deriving, 연산자 정의·고정성, 타입 추론·타입 클래스·디폴팅, Int/Integer/Double, Prelude와 Data.List·Data.Char·Data.Maybe·Control.Monad·System.IO·Text.Read·System.Random 일부, 대화형 `getLine`)을 지원합니다. 외부 패키지, GHC 확장, 다중 매개변수 클래스는 지원하지 않습니다.

## 사용법

### 코드와 그래프

1. 왼쪽 편집기에 코드를 쓰거나 붙여 넣고 **그래프로 변환**을 누릅니다. 진입점(`main :: IO ()`, 없으면 `result` 같은 인자 없는 값)의 그래프가 열립니다.
2. 호출은 이름과 인자마다 슬롯이 있는 알약(ƒ 호출 · λ 함수 값), 매개변수(x)·리터럴(#·Aa)·Output(→), 참조는 `↪ x` 칩이며, 블록 아래에 타입 칩이 붙습니다. 블록을 누르면 **변환된 원문**에서 그 범위가 강조됩니다.
3. 호출 블록을 두 번 누르면 그 호출(실행 기록이 있으면) 또는 정의로 들어가고, λ·do 블록의 나머지는 그 본문으로 들어갑니다. 경로의 **← 코드**로 돌아옵니다.
4. 상단 **실행 main**(값이면 **평가 result**, Ctrl/⌘+Enter)으로 실행합니다. 블록에 반환값 칩(`= 8`)이 붙고, Inspector의 **호출 관계**에서 호출마다 인자·반환값·호출 위치를 봅니다. `getLine`은 Inspector의 입력 칸에서 답합니다.

```haskell
add :: Int -> Int -> Int
add x y = x + y

result :: Int
result = add 3 5
```

### 그래프로 코드 고치기

- **연결**: 블록 오른쪽 출력 포트를 다른 블록의 슬롯이나 Output으로 끌어 놓습니다. 변수(매개변수·참조)는 그 이름이 복사되고, 다른 식은 그 자리로 옮겨지며 원래 자리는 구멍 `_`이 됩니다(Alt/Ctrl을 누르면 복사).
- **구멍 `_`**: 빈 슬롯은 코드의 `_`입니다. 타입 검사는 통과하고(모호한 타입은 GHCi처럼 `()`·`[]`·`IO`로 디폴팅), 실행 중 그 값을 요구하면 “구멍 _” 오류가 납니다.
- **넣기**: 사이드바 라이브러리의 값·함수·생성자를 슬롯에 끌어 놓으면 그 자리를 채우고(`map _ _`처럼 인자마다 구멍), 블록 위에 놓으면 그 블록을 첫 구멍에 넣어 감쌉니다(`negate (f x)`). 누르면 편집기의 커서 위치에 들어갑니다.
- **지우기**: 블록을 고르고 Delete(또는 Inspector의 **지우기**)를 누르면 그 식이 `_`가 됩니다.
- **리터럴·인자**: Inspector에서 수·문자열·Char 리터럴의 값을 고치고, **인자 하나 더 (_)**로 인자를 늘립니다.
- **정의**: 시그니처 카드의 **시그니처**로 타입을, **+ 매개변수**로 모든 방정식에 매개변수를 더합니다. 사이드바의 **+ 함수 / + 타입 / + 클래스**로 새 선언을 덧붙입니다.
- **배치**: 블록을 끌어 옮길 수 있습니다(코드는 그대로, 위치는 브라우저에 저장).

모든 그래프 편집은 먼저 컴파일해 보고 성공할 때만 코드에 반영되며, 실행 취소(↶, Ctrl/⌘ Z) 한 단계입니다. 실행 취소 기록은 코드 텍스트 하나로, 타이핑·그래프 편집·템플릿을 함께 되돌립니다.

### 타입과 클래스

시그니처 카드의 **◎ 타입**은 코드의 모든 `data`/`newtype`을 생성자 블록(필드마다 슬롯)들이 타입으로 주입되는 합으로, 모든 `class`를 메서드와 인스턴스로 그립니다. 블록을 누르면 선언 위치가 강조됩니다.

### 게임과 템플릿

`import Game`은 gloss의 `play`와 Elm식 위젯을 줍니다: `play (program initial view handle step)`, `text`·`button`·`column`·`row`·`heading`·`progress`·`spacer`·`withColor`·`drawing`(그림: `circle`·`circleSolid`·`rectangleSolid`·`translate`·`color`, 색 `red`…, `rgb`), 구독 `withSubscriptions`·`every`·`onKey`, `withStepsPerSecond`. `main`이 `play`하면 게임이 그래프 위 플레이 패널에서 실행됩니다(일시 정지·+1s·다시·닫기, 모델 표시). 게임 상태는 계산 Worker에 있고, 단계마다 시간 제한이 따로 있습니다.

**프로젝트 › 템플릿**에는 인사(IO)·재귀와 리스트, 그리고 게임 10종(빈 게임·클릭 카운터·자판기·님·주사위·데미지·가위바위보·사이먼·하이로우·블랙잭)이 Haskell 코드로 있습니다. **게임 내보내기 (.html)**는 게임을 독립 HTML 파일 하나로 내려받습니다(저장은 프로그램마다 따로).

### 프로젝트

코드는 이 브라우저에 자동 저장됩니다(변환하지 않은 초안도). **프로젝트** 메뉴: 새 코드, 코드 저장(.hs), 코드 열기(.hs), 템플릿, 게임 내보내기. 예전 수동 그래프 프로젝트(.json)는 더 이상 열지 않습니다.

### 로컬 .hs 파일과 모듈

**파일 작업 → .hs 열기**로 여러 파일을 고르고 **평가 대상 모듈**을 정해 변환합니다. `module … where`, export 목록, `import`(한정·별칭·hiding·목록)을 지원하며 순환 import는 거부합니다. 선택한 UTF-8 .hs 파일만 읽습니다(파일 12개, 파일당 40,000자, 전체 120,000자). [예제](test/fixtures/source-modules)의 `Example.result`는 42입니다.

### 한도

호출·노드·리스트 검사 각 200,000회, 계산 1.5초(Worker 강제 종료 4초, `getLine` 대기 중에는 멈춤)이며 재귀 깊이 자체는 제한하지 않습니다(스택 전환). 탐색 기록은 4,000단계·값 참조 10,000개까지 저장합니다. 리스트 결과 표시는 앞 100개·총 300개·중첩 8단계까지만 요구합니다.

## 실행 방법

- Node.js 18 이상, npm

```bash
npm install
npm run dev        # 개발 서버
npm test           # 단위 테스트
npm run test:source-ui        # 브라우저 e2e: 코드·그래프 편집·게임 (로컬 Chrome, CHROME=경로)
npm run test:source-lists     # 리스트·패턴·고차 함수
npm run test:source-timeout   # 4초 Worker 종료
node e2e/source-debug.mjs     # 호출별 값 탐색
node e2e/source-modules.mjs   # 여러 .hs 모듈
npm run build && npm run preview
```

VS Code 확장(`vscode-extension/`)은 `npm run build:vscode`로 앱을 웹뷰에 넣고 `npm run package:vscode`로 .vsix를 만듭니다.

## 프로젝트 구조

- `src/main.js`: 앱 셸(상단 막대, 사이드바·그래프·Inspector 세 열, 도움말, 좁은 화면 탭)
- `src/sourcePanel.js`: 작업 공간 전체 — 코드 편집기·변환·실행·Inspector·실행 취소·프로젝트 메뉴·그래프 편집 적용
- `src/sourceEdit.js`: 그래프 편집을 원문 편집으로(연결·채우기·감싸기·지우기·리터럴·매개변수·시그니처), 괄호는 필요한 곳에만
- `src/sourceLibrary.js`: 사이드바 라이브러리(값, 이 코드의 함수·타입·클래스, 표준 모듈), 끌어 놓기 항목
- `src/sourceGraphView.js`, `src/sourceTypeChain.js`, `src/typeColors.js`: 코드 그래프 그리기·포트 끌기·놓기·블록 배치
- `src/sourceTypeView.js`: 타입·클래스 그래프
- `src/sourceGame.js`, `src/sourcePlayPanel.js`, `src/sourceTemplates.js`: Worker 안의 게임 세션, 플레이 패널, Haskell 템플릿
- `src/sourceUndo.js`: 코드 텍스트의 실행 취소 기록
- `src/hsLexer.js`, `src/hsParser.js`, `src/hsCheck.js`, `src/hsLower.js`, `src/hsPrelude.js`: Haskell 어휘·구문·검사·타입 추론·그래프 낮추기·표준 모듈 이름
- `src/sourceGraph.js`, `src/sourceWorker.js`, `src/sourceRunner.js`: 컴파일·평가·Worker 실행·시간 제한·게임 세션 연결
- `src/sourceTrace.js`, `src/sourceHistory.js`, `src/sourceDebuggerPanel.js`, `src/sourceScope.js`: 실행 기록과 Inspector의 호출 관계
- `src/evaluator.js`, `src/typedEvaluator.js`, `src/ioRuntime.js`, `src/runtime.js`: 지연 평가 그래프 실행기, IO 런타임, 게임 런타임
- `src/typeSystem.js`, `src/classEnv.js`, `src/numericClasses.js`, `src/categoryClasses.js`, `src/inferGraph.js`: 타입 엔진·클래스 해소·숫자/카테고리 클래스·그래프 타입 패스
- `src/player.js`, `src/exportHtml.js`: 위젯 렌더러·독립 플레이어와 HTML 번들러
- `src/examples/`, `src/courses/`, `src/exerciseContent.js`, `src/grader.js`: 예전 그래프 예제·과정·채점(앱에서 로드하지 않음, 기록·검증용)
- `test/`: `npm test`(Node 내장 테스트 러너), `e2e/`: 격리 Chrome 브라우저 테스트
