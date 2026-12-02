# Project Rules

## 프로젝트 방향

Haskell 코드의 구조·함수 관계·계산 과정과 오류를 시각적으로 분석·디버깅하는 도구를 지향한다. main은 Haskell처럼 `main :: IO ()`이며 IO 런타임이 수행한다. 앱은 작업 공간 하나다(수동 그래프 탭은 없앴다): 왼쪽 Haskell 코드가 유일한 원본, 가운데 그래프는 코드에서 만들어지고 그래프를 고치면 코드가 다시 쓰인다(양방향 편집), 오른쪽은 Inspector. Haskell 2010 대부분(레이아웃, 가드·where·let·case·do·λ·섹션·리스트 내포·범위, 튜플, 리터럴·생성자·as·lazy 패턴, data/newtype/레코드/type/class/instance(직접 쓴 Num 인스턴스 포함)·deriving, 연산자 정의·고정성, 타입 추론·다형성·타입 클래스·디폴팅, Int(64비트 wrap)/Integer(무제한)/Double, Prelude와 Data.List·Data.Char·Data.Maybe·Control.Monad·System.IO·Text.Read·System.Random(randomRIO) 일부, 대화형 getLine, 게임용 `import Game`)의 코드 → 그래프 → Graph JS 평가·실행 기록·게임 실행을 제공한다. 식의 `_`는 구멍(그래프의 빈 슬롯)이다. 외부 패키지, 타입 패밀리·GADT 같은 GHC 확장, 다중 매개변수 클래스는 지원하지 않는다. 예전 수동 그래프 프로젝트(.json·자동 저장)는 열지 않는다(지원 종료).

## 아키텍처 개요
- `src/sourceError.js`, `sourceParser.js`: 원문 위치를 가진 오류(SourceError)와 파싱 진입점(`parseSource` = hsParser).
- `src/hsLexer.js`, `hsParser.js`: Haskell 2010 어휘(한정 이름, 연산자 기호, 모든 이스케이프·문자열 간격, 중첩 블록 주석·프라그마)와 구문. 레이아웃 규칙은 파서가 줄·열로 적용한다(parse-error(t) 규칙 포함). 중위 식·패턴은 평평한 목록으로 두고 고정성으로 나중에 푼다.
- `src/hsPrelude.js`: Prelude와 표준 모듈(Data.List·Data.Char·Data.Maybe·Data.Either·Control.Monad·Data.Function·Data.Ord·Data.Functor·Data.Foldable·System.IO·Text.Read·System.Random 일부, 앱의 게임 모듈 `Game` — play·program·withSubscriptions·위젯·그림·색)의 이름 → 엔진 내장 함수·생성자, Prelude 연산자 고정성, Haskell로 쓴 일부 Prelude(`PRELUDE_SOURCE`, 쓰인 것만 컴파일).
- `src/hsCheck.js`: 모듈·import(한정·별칭·hiding·목록, 순환 거부)·export와 GHC의 모호성 규칙(Prelude와 같은 이름의 최상위 정의는 한정하거나 hiding), data/newtype/type/class/instance(엔진 형식 typeDecls·classDecls로 선언; 엔진 내부 타입 이름과 겹치는 사용자 타입은 내부적으로 `Name'`), `instance Num T`는 메서드를 엔진의 수 계층(AddSemigroup `+`, MulSemigroup `*`, AddGroup `negate`·`-`, Semiring `fromInteger`, Ring `abs`·`signum`)의 written 인스턴스로 나누고 GHC 기본 구현(negate = 0 - x, 0·1 = fromInteger)이나 실행 시 오류로 빠진 메서드를 채운다(classMethods.js의 HASKELL_METHODS, evaluator의 fromIntegerVia·minusAt 디스패치), 코어로의 디슈가링(λ·let rec·match·fallthrough), HM + 타입 클래스 추론(의존 SCC, 시그니처는 경직 변수, 단형성 제한, 디폴팅, Integral ⇒ Enum). 식의 `_`는 구멍(`holeF`, 아무 타입, 요구되면 오류): 구멍만이 정하는 모호한 변수는 GHCi처럼 `()`·`[]`·`IO` 중 맞는 것으로 디폴팅한다.
- `src/hsLower.js`: 코어 → 노드 그래프. λ·지역 함수는 람다 리프팅(자유 변수가 앞 매개변수, 사용처는 부분 적용 클로저), 지역 값은 공유 노드, 패턴 매칭은 행마다 클로저를 받는 `sourceMatch` 노드(evaluator가 순서대로 시도, 모든 가드가 실패하면 다음 행). 내장 수 타입이 아닌 타입의 수 리터럴 패턴은 `litEq`로, 행 뒤에 받는 검사 클로저 `\x -> x == k`(그 타입의 Eq·fromInteger)로 비교한다(값이 내장 수면 바로 비교). 함수 본체는 행·λ보다 먼저 등록해 그래프 타입 패스가 선언 타입으로 재귀를 만나게 한다.
- `src/sourcePrimitives.js`, `sourceSchemes.js`: 코드 경로의 추가 내장 함수 구현과 타입(리스트·문자열·Data.Char·Maybe·Either·수치·Enum/Bounded/Read/Random·IO 보조). Read·Enum·Bounded·Random은 메서드 없는 클래스로, 원시 함수가 사전의 타입을 읽는다.
- `src/sourceValue.js`: 제한된 표시 요청(리스트·문자열·튜플·생성자). 전체 리스트나 클로저 인자를 추적/직렬화 때문에 강제하지 않는다.
- `src/sourceGraph.js`: 컴파일(hsCheck → hsLower → 앱 타입 패스 검사)과 평가. 문서의 types·classes·instances를 실행기에 넘기고, 한 노드짜리 진입 그래프로 평가한다. `IO …` 값은 runIO로 수행하며 getLine에서 `{ waiting, output, resume }`을, play에서 게임 세션 `game`(sourceGame.js)을 돌려준다. 소스 평가에서 Int/Integer는 안전 정수면 number, 넘으면 BigInt(Int는 64비트 wrap).
- `src/sourceWorker.js`, `sourceRunner.js`: 기존 평가기를 별도 Worker에서 실행하고 실제 계산 중단·4초 강제 종료를 담당한다. getLine 대기 중에는 시간 제한을 멈추고 `{ input }` 메시지로 이어서 실행한다(코드 패널의 입력 칸). 오래된 응답은 버린다. main이 play하면 Worker는 게임을 붙잡고 남아 `{ game: dispatch|tick|key|reset }` 요청마다 다음 프레임을 돌려준다(요청마다 2초 제한, 닫거나 다시 실행하면 종료). 코드 경로의 한도는 sourceGraph의 SOURCE_LIMITS(호출/노드/리스트 검사 각 200,000·1.5초·노드 기록 200,000)이며 재귀 깊이 자체는 제한하지 않는다: evaluator의 스택 전환(`stackSwitch` 150)이 thunk 강제가 그만큼 중첩되면 가장 깊은 미완료 thunk부터 새 JS 스택에서 평가하고 다시 시도하며, 다시 시도하는 thunk는 같은 호출 프레임을 재사용한다(`depth`/`demandDepth`는 한 스택 구간의 보호선). 소스 lazy foldl은 누산 thunk를 강제하지 않고 돌려준다. 수동 그래프 한도와 평가 방식은 바꾸지 않는다. div/mod의 안전 정수용 정확한 나눗셈도 이 경로에서만 적용한다. 추적은 인자를 추가 강제하지 않고 호출·부모 ID를 보존한다.
- `src/sourceTrace.js`, `sourceHistory.js`: thunk 완료를 수동 관찰해 탐색 기록을 수집한다. 값 참조 10,000개와 4,000단계를 저장한다. 기록은 그래프 블록의 상태(평가 중 · 반환 · 오류)와 값 칩, 호출 노드 두 번 누르기로 그 호출 열기에 쓰인다. 값 표시 자체로 thunk를 강제하지 않는다.
- `src/sourceDocument.js`, `sourcePanel.js`: 버전 문서(변환 성공 때만 그래프 교체, 붙여넣기 초안은 타이핑마다 저장, 다시 변환해도 보던 함수 유지)와 작업 공간 전체: 코드 편집기(붙여넣기/파일 작업 칩), 사이드바 라이브러리, Graph 안의 표시·원문 범위 대응(선택한 블록의 범위는 편집기 textarea 아래의 강조 레이어 `.code-input-highlight`에 칠한다 — 따로 보는 변환된 원문은 없다), Inspector(보고 있는 함수와 결과·표준 출력·getLine 입력만 — 호출 관계·변수 소속·원문 범위·리터럴 편집 칸은 없다), 실행 취소(sourceUndo.js의 코드 텍스트 기록 하나 — 타이핑·그래프 편집·템플릿), 프로젝트 메뉴(새 코드·.hs 저장/열기·템플릿·게임 내보내기). 그래프 편집은 sourceEdit.js로 새 원문을 만들어 먼저 컴파일해 보고 성공할 때만 적용한다. 그래프는 진입점(`defaultFunction`: main :: IO () → result → 인자 없는 값)에서 열리고, 호출 노드 두 번 누르기(그 노드가 만든 기록된 호출, 없으면 정의, λ·do 나머지는 끌어올린 본문)로 들어가며, 경로 `← 코드 / ƒ 함수 · 호출 #n`의 ← 코드로 돌아온다. 위에는 시그니처 카드(꺾쇠 타입 칩)와 시그니처·+ 매개변수·◎ 타입 버튼, 오른쪽 아래 확대·축소·맞추기, 아래 막대에 블록·연결 수. 실행 버튼은 IO면 `실행`, 값이면 `평가`. 블록 배치는 본문·위치·라벨별로 localStorage에 저장한다.
- `src/sourceGraphView.js`, `sourceTypeChain.js`, `typeColors.js`: 코드 그래프를 그린다(예전 수동 그래프의 시각 언어) — 호출은 이름과 인자마다 슬롯이 있는 알약(ƒ 호출 · λ 함수 값), 매개변수 x·리터럴 #/Aa·Output →, 참조는 `↪ x` 칩, 출력 포트는 오른쪽 끝, 슬롯으로 가는 선은 노드 아래 통로로 돌아 올라간다(main.js의 drawConnections와 같은 경로). 노드 아래에 타입(출력된 타입 문자열을 파싱해 수동 그래프의 `type-chain`/`tc-seg`/`tn` 마크업과 같은 색으로)과 반환값 칩. 상태는 채움색이 아니라 테두리·포트·칩(평가 중 주황 점선 · 반환 보라 · 오류 빨강), 스코프는 함수마다 색을 바꾸지 않고 연보라 하나. 타입 색 표(TYPE_COLORS 등)는 typeColors.js. 편집: 출력 포트를 슬롯·Output으로 끌기(connect), 사이드바 항목을 슬롯에 놓기(fill)·블록에 놓기(wrap), 블록 끌어 옮기기(layout). 구멍 노드는 그리지 않고 그 슬롯을 빈 슬롯으로 표시한다.
- `src/sourceEdit.js`: 그래프 편집 → 원문 편집(순수 함수): 노드의 원문 범위(`locations`)를 바꿔 쓴다 — 슬롯 채우기·연결(변수는 복사, 식은 옮기고 원래 자리는 `_`)·감싸기(첫 구멍에)·지우기(`_`)·리터럴·인자 더하기·정의/매개변수/시그니처 추가. 괄호는 필요한 곳에만(원자·여는 문맥·연산자 피연산자). 컴파일러가 만든 자리(방정식 선택, do·행 클로저)는 고칠 수 없다.
- `src/sourceLibrary.js`: 사이드바 라이브러리 — 값 모양, 이 코드의 함수·생성자·메서드(+ 함수/타입/클래스 추가), 표준 모듈(Prelude·Data.List…·Game) 목록과 타입. 항목은 구멍 있는 Haskell 텍스트(`map _ _`)이고 끌어 놓거나 눌러 편집기에 넣는다. Ctrl/⌘ K 검색.
- `src/sourceTypeView.js`: ◎ 타입 보기 — data/newtype은 생성자(필드 슬롯) 블록들이 타입으로 주입되는 합, class는 메서드와 인스턴스. 누르면 선언 위치를 강조한다(예전 타입 우주의 자리).
- `src/sourceGame.js`, `sourcePlayPanel.js`, `sourceTemplates.js`: Worker 안의 게임 세션(runtime.js의 createGame, 위젯 트리의 메시지는 인덱스로), 그래프 위 플레이 패널(틱·클릭·키·다시·닫기), Haskell 템플릿(인사·재귀와 리스트·게임 10종 — 예전 examples/의 Haskell판). 게임 내보내기는 문서의 그래프·타입과 elaborationData(typedEvaluator.js)를 player.js에 넣는다(`source: true`면 소스 수 의미론, 저장은 코드 해시별).
- `src/sourceFiles.js`: 선택된 UTF-8 .hs 파일만 읽고 줄바꿈·크기를 처리한다. 그래프·추적 위치는 파일 식별자와 버전을 포함한다. 파일 보기와 평가 대상은 독립이며 파일 문서는 붙여넣기 저장소와 분리한다.
- `src/ioRuntime.js`: IO 런타임. IO 값은 evaluator가 만드는 지연 데이터 `Pure | Bind | PutStr | GetLine | Play | Effect`(효과 함자 위의 자유 모나드, `Monad IO`는 categoryClasses·evaluator PRIM)이고, 평가는 효과를 일으키지 않는다. 자체 연속 스택으로 Bind의 왼쪽만 강제하며 수행하고, getLine·play에서 멈춰 이어서 실행할 연속을 돌려준다(evaluator의 `runIO`/`performIO`/`resume`).
- `src/programEntry.js`, `src/project.js`, `src/signature.js`, `src/haskellPrint.js`, `src/definitionViews.js`, `src/valueParser.js`, `src/typeEdits.js`: 예전 수동 그래프 편집기의 그래프 모델 보조(진입점 판별·프로젝트 직렬화·시그니처 동기화·그래프 → 하스켈 출력·정의 그래프·값 파서·유도 함수 편집). 앱 UI는 쓰지 않으며 엔진 테스트와 과정 데이터가 쓴다.
- `src/main.js`: 앱 셸만 — 상단 막대(도움말), 세 열(사이드바·그래프·Inspector), 좁은 화면 아래 탭(코드·그래프·속성), Workspace 너비 조절, 그리고 initSourcePanel.
- `src/typeSystem.js`: 힌들리-밀너 타입 엔진과 kind(`*`, `k₁ -> k₂`) 검사.
- `src/typeExpr.js`: 타입을 노드로 다루기(타입 생성자 = 타입 수준 함수, 함수 타입 = 커링된 꺽쇠 사슬 `A ▸ B ▸ C`, 구멍 `_`)와 본체 매개변수·Output의 타입 주석(부분 타입 시그니처) 해석, 클래스 노드(작업 공간의 CLASSES에서 타입 변수로 끌어와 고정하는 제약 `Ord a =>`, Output의 `context`).
- `src/builtinSchemes.js`: 기초 함수들의 타입 스킴 테이블.
- `src/classEnv.js`: 클래스 환경과 제약 해소 엔진(문맥 있는 인스턴스, entailment, context reduction, 디폴팅, 인스턴스 키 `Cls@Head`와 모든 클래스의 사전 증거 생성).
- `src/numericClasses.js`: 숫자 타입클래스 계층과 인스턴스 선언.
- `src/categoryClasses.js`: 카테고리 클래스(Semigroup, Monoid, PartialOrd, Lattice, VectorSpace, Functor, Foldable, Traversable, Applicative, Monad) 선언과 인스턴스, Data.Monoid 래퍼(`Sum`, `Product`, `Min`, `Max`, `First`, `Last`, `Any`, `All`, `Endo` — 타입은 library.js)와 `State s` 모나드의 인스턴스, 쌍 `(a, b)`의 성분별 벡터 구조, `Functor Widget`(메시지 바꾸기).
- `src/classGroups.js`: 클래스를 보여주는 방식(작업별 그룹, 숫자 계층의 하스켈 이름 별칭 `Ring`→`Num` 등 — 표시 전용, 엔진은 구조적 이름 유지).
- `src/prelude.js`: 모든 클래스·인스턴스 선언을 불러오고 해소 엔진을 다시 내보내는 진입점.
- `src/typeDecls.js`: 사용자 타입 선언(하스켈 `data`/`newtype`, 타입 매개변수 포함, 매개변수의 kind 추론)과 그로부터 유도되는 함수·인스턴스.
- `src/classMethods.js`: 내장 클래스의 선언(메서드와 최소 완전 정의 MINIMAL).
- `src/classDecls.js`: 사용자 클래스 선언(메서드·기본 구현·상위 클래스·인스턴스)과, 내장 클래스에 직접 작성한 인스턴스(프로젝트의 `instances`, 같은 `{ head, context, methods }` 모양 — Prelude가 선언한 타입이면 내장 인스턴스를 대신함)의 검사와 해석.
- `src/instanceTable.js`: 모든 인스턴스의 런타임 사전 표(prim·stock·pointwise·newtype·written, 상위 클래스 증거).
- `src/inferGraph.js`: 캔버스 그래프 연결로부터 타입을 추론하는 패스(모든 클래스 제약·리터럴의 사전 전달 elaboration, GHC식 모호성 검사·디폴팅 포함).
- `src/evaluator.js`: 그래프를 지연 평가하는 실행기(메서드는 값 모양이 아니라 사전으로 고른다).
- `src/typedEvaluator.js`: 실행할 그래프를 스스로 타입 검사해 elaboration을 만드는 실행기(테스트·스크립트용).
- `src/literals.js`: 리터럴 파서(리터럴 노드의 값, 예전 프로젝트의 슬롯 인라인 텍스트).
- `src/dataTypes.js`: 내장 유도 타입(리스트, Maybe, Either, Ordering, Char, ())의 인스턴스와 런타임 표현.
- `src/exerciseContent.js`: 앱에서 로드하지 않는 과거 연습 과정(기록·검증용)(`COURSES`): 기초(산술 연산자 → 논리 연산자 → 리스트), 그리고 템플릿 게임마다 하나씩(빈 게임 → 자판기 → 님 → 주사위 → 데미지 → 가위바위보 → 사이먼 → 하이로우 → 클릭 카운터 → 블랙잭). 문제 종류는 타입 쓰기(`type`), 고르기(`choice`), 캔버스에서 함수 만들기(`build`: 시그니처·테스트, 함수를 돌려주는 함수는 `params`가 화살표보다 적고, 테스트의 `after`로 결과의 일부 보기), 타입 선언하기(`declare`).
- `src/courses/`: 게임 과정(템플릿 하나당 파일 하나): 함수·타입 하나당 단원 하나 — 그 함수로 이끄는 문제들과 만들기 — 를 파트로 묶음, 템플릿과 같은 이름·타입이라 다 만들면 같은 게임. `common.js`는 단원·step·main 공통 조각.
- `src/grader.js`: 연습 문제 채점. 타입 답은 문자열이 아니라 타입으로 비교(변수 이름 바꾸기, 제약은 entailment — `Num`과 엔진의 `Ring`이 같음), 만들기 문제는 시그니처 → 본체 타입 검사 → 추론 타입이 요구 타입을 포섭(subsumption) → 테스트 순(테스트 값은 리터럴·리스트·쌍·생성자/함수 적용), 선언 문제는 생성자 순서·필드·deriving.
- 과거 학습 UI 모듈(`learningPanel.js`, `exercisePanel.js`)은 제거했다. 학습·과정 데이터와 채점 모듈은 보존하며 기존 localStorage 진행 기록을 삭제하거나 변환하지 않는다.
- `src/laws.js`: 클래스·함수 법칙 검사기.
- `src/runtime.js`: `Program` 값을 실행하는 게임 런타임(createGame: 메시지·시간·구독·되감기). 코드의 게임은 sourceGame.js가 Worker 안에서 쓴다.
- `src/workspaceResize.js`: 사이드바(코드) 너비를 저장한다. 좁은 화면은 아래 탭을 사용한다.
- `src/library.js`: Prelude 함수 표와 하스켈로 선언한 Prelude 타입(생성자·분기 함수, 곱 `(a, b)`와 `uncurry`), 그 원시 함수(`prim:`).
- `src/examples/`: 예전 그래프 템플릿 프로젝트와 빌더(함수 표 `*_FUNCTIONS`는 게임 과정의 참조 답). 앱의 템플릿은 sourceTemplates.js의 Haskell 코드다.
- `src/player.js`: 위젯 렌더러(플레이 패널도 씀)와 내보낸 게임의 독립 플레이어.
- `src/exportHtml.js`: 독립 HTML 내보내기(번들러).
- `src/style.css`: 레이아웃과 반응형 스타일.
- `vscode-extension/`: VS Code 확장(웹뷰). `npm run build:vscode`가 앱을 `media/`로 빌드하고(`--base ./`, git 제외) `extension.js`가 CSP·nonce를 넣어 그대로 띄운다. `media-shim/webview-shim.js`가 웹뷰 차이를 맞춘다: 계산 Worker는 원본을 페이지에 넣어 blob으로 시작, `a.download` blob은 저장 대화상자로, 편집기의 .hs는 코드 탭 붙여넣기 → 변환. `npm run package:vscode`로 .vsix.

## 기초 함수
기초 함수(`zero`, `add`, `identity`, `apply`, `compose`, `isZero`, `ifThenElse`)는 수정하지 않는다.

## 카테고리 이론
이 프로젝트의 타입 구조는 카테고리 이론을 따른다.

## 타입 시스템
이 프로젝트의 타입 시스템은 inductive structure를 따른다.

## 람다 대수
이 프로젝트의 함수 구조는 람다 대수 이론을 따른다.
