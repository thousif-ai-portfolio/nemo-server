export const EXPENSE_CATEGORIES = ['housing', 'groceries', 'food', 'transport', 'utilities', 'shopping', 'entertainment', 'subscriptions', 'health', 'debt', 'other'] as const;
export const INCOME_CATEGORIES = ['salary', 'freelance', 'business', 'interest', 'other-income'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

/** Bills that arrive whether or not you feel like spending. They are held back from "safe to spend". */
export const COMMITTED: ExpenseCategory[] = ['housing', 'utilities', 'subscriptions', 'debt'];

export const LABEL: Record<string, string> = {
  housing: 'Housing', groceries: 'Groceries', food: 'Eating out', transport: 'Transport', utilities: 'Bills & utilities',
  shopping: 'Shopping', entertainment: 'Entertainment', subscriptions: 'Subscriptions', health: 'Healthcare', debt: 'Debt repayments',
  other: 'Other', salary: 'Salary', freelance: 'Freelance', business: 'Business', interest: 'Interest', 'other-income': 'Other income', total: 'Monthly',
};

// Order matters: the first match wins, so specific merchants come before general words.
const EXPENSE_WORDS: [ExpenseCategory, RegExp][] = [
  ['subscriptions', /\b(netflix|spotify|prime video|amazon prime|hotstar|jiohotstar|youtube premium|apple\.com|icloud|google (one|play|storage)|chatgpt|openai|subscriptions?|sonyliv|zee5|audible|membership|gym)\b/i],
  ['debt', /\b(emi|loans?|credit card|card payment|cred|bajaj fin\w*|repayments?|debts?|slice|lazypay|simpl)\b/i],
  ['housing', /\b(rent|landlord|housing|house|home loan|nobroker|society|maintenance|pg|hostel|mortgage)\b/i],
  ['groceries', /\b(grocer(y|ies)|bigbasket|blinkit|zepto|instamart|dmart|more retail|reliance (fresh|smart)|supermarket|kirana|vegetables?|milk|jiomart)\b/i],
  ['food', /\b(zomato|swiggy|restaurants?|cafe|coffee|starbucks|dominos?|pizza|kfc|mcdonald\w*|burger|eating out|dining|lunch|dinner|breakfast|snacks?|food|tea|chai|biryani)\b/i],
  ['transport', /\b(uber|ola|rapido|metro|irctc|redbus|petrol|fuel|diesel|hpcl|iocl|bpcl|indian ?oil|parking|fastag|transport\w*|travel\w*|bus|train|cab|taxi|auto|commut\w*|flight|indigo)\b/i],
  ['utilities', /\b(electric\w*|bescom|water|gas|broadband|internet|wi-?fi|airtel|jio|vodafone|\bvi\b|bsnl|recharge|utilit\w*|bills?|phone|mobile|act fibernet|dth)\b/i],
  ['health', /\b(hospital|pharm\w*|apollo|medplus|1mg|pharmeasy|doctor|clinic|health\w*|medic\w*|dental|insurance)\b/i],
  ['entertainment', /\b(bookmyshow|pvr|inox|movies?|cinema|entertainment|games?|gaming|steam|concert|party|outings?|fun)\b/i],
  ['shopping', /\b(amazon|flipkart|myntra|ajio|meesho|nykaa|shopping|clothes|shoes|headphones?|decathlon|croma|ikea|lifestyle|zara|h&m)\b/i],
];
const INCOME_WORDS: [string, RegExp][] = [
  ['salary', /\b(salary|payroll|wages?|paycheck|stipend|sal|job|take home)\b/i],
  ['freelance', /\b(freelanc\w*|upwork|fiverr|gig|contract|client|side (income|hustle))\b/i],
  ['business', /\b(business|shop|sales)\b/i],
  ['interest', /\b(interest|int\.?pd|dividend)\b/i],
];

export const expenseCategory = (text: string): ExpenseCategory => EXPENSE_WORDS.find(([, re]) => re.test(text))?.[0] ?? 'other';
export const incomeCategory = (text: string): string => INCOME_WORDS.find(([, re]) => re.test(text))?.[0] ?? 'other-income';
export const EXPENSE_MATCHERS = EXPENSE_WORDS;
