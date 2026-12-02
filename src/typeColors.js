// One colour per type, shared by every place a type is drawn: the manual
// graph's chevrons and slots, and the code graph's type chips.
export const TYPE_COLORS = { Int: '#4f8ef7', Integer: '#e8b23c', Word: '#35b4e0', Float: '#3cbe84', Double: '#a96ef0', Rational: '#d66bd1', Natural: '#e07a5f', Bool: '#ed6b84' }
export const VAR_PALETTE = ['#8b7cf2', '#5fa8e8', '#3cbe9e', '#e8b23c', '#ed8fa8', '#4fc2c2', '#b98fef', '#f0954a']
export const FN_TYPE_COLOR = '#6c5ce7'
export const USER_TYPE_PALETTE = ['#e07a5f', '#3d9970', '#d4a017', '#c2508a', '#2f8fb8', '#8a6bd6', '#d9653b'] // declared types: one steady colour each, by name
export const NEUTRAL_TYPE_COLOR = '#9691a8'

export const userTypeColor = (name) => USER_TYPE_PALETTE[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % USER_TYPE_PALETTE.length]
export const varColor = (name) => VAR_PALETTE[name.charCodeAt(0) % VAR_PALETTE.length]
