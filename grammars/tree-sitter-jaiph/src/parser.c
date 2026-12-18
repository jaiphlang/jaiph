#include "tree_sitter/parser.h"

#if defined(__GNUC__) || defined(__clang__)
#pragma GCC diagnostic ignored "-Wmissing-field-initializers"
#endif

#define LANGUAGE_VERSION 14
#define STATE_COUNT 24
#define LARGE_STATE_COUNT 14
#define SYMBOL_COUNT 90
#define ALIAS_COUNT 0
#define TOKEN_COUNT 81
#define EXTERNAL_TOKEN_COUNT 0
#define FIELD_COUNT 2
#define MAX_ALIAS_SEQUENCE_LENGTH 4
#define PRODUCTION_ID_COUNT 5

enum ts_symbol_identifiers {
  sym_identifier = 1,
  anon_sym_import = 2,
  anon_sym_export = 3,
  anon_sym_as = 4,
  anon_sym_config = 5,
  anon_sym_channel = 6,
  anon_sym_script = 7,
  anon_sym_def = 8,
  anon_sym_test = 9,
  anon_sym_use = 10,
  anon_sym_env = 11,
  anon_sym_type = 12,
  anon_sym_const = 13,
  anon_sym_prompt = 14,
  anon_sym_log = 15,
  anon_sym_logerr = 16,
  anon_sym_logwarn = 17,
  anon_sym_fail = 18,
  anon_sym_return = 19,
  anon_sym_send = 20,
  anon_sym_recover = 21,
  anon_sym_catch = 22,
  anon_sym_stdin = 23,
  anon_sym_if = 24,
  anon_sym_else = 25,
  anon_sym_for = 26,
  anon_sym_in = 27,
  anon_sym_match = 28,
  anon_sym_async = 29,
  anon_sym_returns = 30,
  anon_sym_not = 31,
  anon_sym_fold = 32,
  anon_sym_mock = 33,
  anon_sym_allow_failure = 34,
  anon_sym_expect_contain = 35,
  anon_sym_expect_not_contain = 36,
  anon_sym_expect_equal = 37,
  anon_sym_true = 38,
  anon_sym_false = 39,
  anon_sym_LBRACE = 40,
  anon_sym_RBRACE = 41,
  anon_sym_LPAREN = 42,
  anon_sym_RPAREN = 43,
  anon_sym_LBRACK = 44,
  anon_sym_RBRACK = 45,
  anon_sym_DOT = 46,
  anon_sym_COMMA = 47,
  anon_sym_COLON = 48,
  anon_sym_QMARK = 49,
  sym_comment = 50,
  anon_sym_DASH_GT = 51,
  anon_sym_EQ_GT = 52,
  anon_sym_EQ_EQ = 53,
  anon_sym_BANG_EQ = 54,
  anon_sym_EQ_TILDE = 55,
  anon_sym_BANG_TILDE = 56,
  anon_sym_LT_EQ = 57,
  anon_sym_GT_EQ = 58,
  anon_sym_QMARK_QMARK = 59,
  anon_sym_AMP_AMP = 60,
  anon_sym_PIPE_PIPE = 61,
  anon_sym_LT = 62,
  anon_sym_GT = 63,
  anon_sym_PIPE = 64,
  anon_sym_BANG = 65,
  anon_sym_EQ = 66,
  sym_number = 67,
  sym_qualified_identifier = 68,
  sym_regex = 69,
  anon_sym_DQUOTE = 70,
  anon_sym_DQUOTE2 = 71,
  sym_grant_interpolation = 72,
  sym__string_piece = 73,
  sym_triple_string = 74,
  sym__quote_body = 75,
  sym__quote_body_immediate = 76,
  anon_sym_SQUOTE_SQUOTE_SQUOTE = 77,
  anon_sym_SQUOTE_SQUOTE_SQUOTE2 = 78,
  sym_tag_word = 79,
  sym_fence_content = 80,
  sym_source_file = 81,
  sym__token = 82,
  sym_operator = 83,
  sym_string = 84,
  sym_quote_script = 85,
  sym_fenced_block = 86,
  sym__script_tag = 87,
  aux_sym_source_file_repeat1 = 88,
  aux_sym_string_repeat1 = 89,
};

static const char * const ts_symbol_names[] = {
  [ts_builtin_sym_end] = "end",
  [sym_identifier] = "identifier",
  [anon_sym_import] = "import",
  [anon_sym_export] = "export",
  [anon_sym_as] = "as",
  [anon_sym_config] = "config",
  [anon_sym_channel] = "channel",
  [anon_sym_script] = "script",
  [anon_sym_def] = "def",
  [anon_sym_test] = "test",
  [anon_sym_use] = "use",
  [anon_sym_env] = "env",
  [anon_sym_type] = "type",
  [anon_sym_const] = "const",
  [anon_sym_prompt] = "prompt",
  [anon_sym_log] = "log",
  [anon_sym_logerr] = "logerr",
  [anon_sym_logwarn] = "logwarn",
  [anon_sym_fail] = "fail",
  [anon_sym_return] = "return",
  [anon_sym_send] = "send",
  [anon_sym_recover] = "recover",
  [anon_sym_catch] = "catch",
  [anon_sym_stdin] = "stdin",
  [anon_sym_if] = "if",
  [anon_sym_else] = "else",
  [anon_sym_for] = "for",
  [anon_sym_in] = "in",
  [anon_sym_match] = "match",
  [anon_sym_async] = "async",
  [anon_sym_returns] = "returns",
  [anon_sym_not] = "not",
  [anon_sym_fold] = "fold",
  [anon_sym_mock] = "mock",
  [anon_sym_allow_failure] = "allow_failure",
  [anon_sym_expect_contain] = "expect_contain",
  [anon_sym_expect_not_contain] = "expect_not_contain",
  [anon_sym_expect_equal] = "expect_equal",
  [anon_sym_true] = "true",
  [anon_sym_false] = "false",
  [anon_sym_LBRACE] = "{",
  [anon_sym_RBRACE] = "}",
  [anon_sym_LPAREN] = "(",
  [anon_sym_RPAREN] = ")",
  [anon_sym_LBRACK] = "[",
  [anon_sym_RBRACK] = "]",
  [anon_sym_DOT] = ".",
  [anon_sym_COMMA] = ",",
  [anon_sym_COLON] = ":",
  [anon_sym_QMARK] = "\?",
  [sym_comment] = "comment",
  [anon_sym_DASH_GT] = "->",
  [anon_sym_EQ_GT] = "=>",
  [anon_sym_EQ_EQ] = "==",
  [anon_sym_BANG_EQ] = "!=",
  [anon_sym_EQ_TILDE] = "=~",
  [anon_sym_BANG_TILDE] = "!~",
  [anon_sym_LT_EQ] = "<=",
  [anon_sym_GT_EQ] = ">=",
  [anon_sym_QMARK_QMARK] = "\?\?",
  [anon_sym_AMP_AMP] = "&&",
  [anon_sym_PIPE_PIPE] = "||",
  [anon_sym_LT] = "<",
  [anon_sym_GT] = ">",
  [anon_sym_PIPE] = "|",
  [anon_sym_BANG] = "!",
  [anon_sym_EQ] = "=",
  [sym_number] = "number",
  [sym_qualified_identifier] = "qualified_identifier",
  [sym_regex] = "regex",
  [anon_sym_DQUOTE] = "\"",
  [anon_sym_DQUOTE2] = "\"",
  [sym_grant_interpolation] = "grant_interpolation",
  [sym__string_piece] = "_string_piece",
  [sym_triple_string] = "triple_string",
  [sym__quote_body] = "_quote_body",
  [sym__quote_body_immediate] = "_quote_body_immediate",
  [anon_sym_SQUOTE_SQUOTE_SQUOTE] = "'''",
  [anon_sym_SQUOTE_SQUOTE_SQUOTE2] = "'''",
  [sym_tag_word] = "language",
  [sym_fence_content] = "embedded",
  [sym_source_file] = "source_file",
  [sym__token] = "_token",
  [sym_operator] = "operator",
  [sym_string] = "string",
  [sym_quote_script] = "quote_script",
  [sym_fenced_block] = "fenced_block",
  [sym__script_tag] = "_script_tag",
  [aux_sym_source_file_repeat1] = "source_file_repeat1",
  [aux_sym_string_repeat1] = "string_repeat1",
};

static const TSSymbol ts_symbol_map[] = {
  [ts_builtin_sym_end] = ts_builtin_sym_end,
  [sym_identifier] = sym_identifier,
  [anon_sym_import] = anon_sym_import,
  [anon_sym_export] = anon_sym_export,
  [anon_sym_as] = anon_sym_as,
  [anon_sym_config] = anon_sym_config,
  [anon_sym_channel] = anon_sym_channel,
  [anon_sym_script] = anon_sym_script,
  [anon_sym_def] = anon_sym_def,
  [anon_sym_test] = anon_sym_test,
  [anon_sym_use] = anon_sym_use,
  [anon_sym_env] = anon_sym_env,
  [anon_sym_type] = anon_sym_type,
  [anon_sym_const] = anon_sym_const,
  [anon_sym_prompt] = anon_sym_prompt,
  [anon_sym_log] = anon_sym_log,
  [anon_sym_logerr] = anon_sym_logerr,
  [anon_sym_logwarn] = anon_sym_logwarn,
  [anon_sym_fail] = anon_sym_fail,
  [anon_sym_return] = anon_sym_return,
  [anon_sym_send] = anon_sym_send,
  [anon_sym_recover] = anon_sym_recover,
  [anon_sym_catch] = anon_sym_catch,
  [anon_sym_stdin] = anon_sym_stdin,
  [anon_sym_if] = anon_sym_if,
  [anon_sym_else] = anon_sym_else,
  [anon_sym_for] = anon_sym_for,
  [anon_sym_in] = anon_sym_in,
  [anon_sym_match] = anon_sym_match,
  [anon_sym_async] = anon_sym_async,
  [anon_sym_returns] = anon_sym_returns,
  [anon_sym_not] = anon_sym_not,
  [anon_sym_fold] = anon_sym_fold,
  [anon_sym_mock] = anon_sym_mock,
  [anon_sym_allow_failure] = anon_sym_allow_failure,
  [anon_sym_expect_contain] = anon_sym_expect_contain,
  [anon_sym_expect_not_contain] = anon_sym_expect_not_contain,
  [anon_sym_expect_equal] = anon_sym_expect_equal,
  [anon_sym_true] = anon_sym_true,
  [anon_sym_false] = anon_sym_false,
  [anon_sym_LBRACE] = anon_sym_LBRACE,
  [anon_sym_RBRACE] = anon_sym_RBRACE,
  [anon_sym_LPAREN] = anon_sym_LPAREN,
  [anon_sym_RPAREN] = anon_sym_RPAREN,
  [anon_sym_LBRACK] = anon_sym_LBRACK,
  [anon_sym_RBRACK] = anon_sym_RBRACK,
  [anon_sym_DOT] = anon_sym_DOT,
  [anon_sym_COMMA] = anon_sym_COMMA,
  [anon_sym_COLON] = anon_sym_COLON,
  [anon_sym_QMARK] = anon_sym_QMARK,
  [sym_comment] = sym_comment,
  [anon_sym_DASH_GT] = anon_sym_DASH_GT,
  [anon_sym_EQ_GT] = anon_sym_EQ_GT,
  [anon_sym_EQ_EQ] = anon_sym_EQ_EQ,
  [anon_sym_BANG_EQ] = anon_sym_BANG_EQ,
  [anon_sym_EQ_TILDE] = anon_sym_EQ_TILDE,
  [anon_sym_BANG_TILDE] = anon_sym_BANG_TILDE,
  [anon_sym_LT_EQ] = anon_sym_LT_EQ,
  [anon_sym_GT_EQ] = anon_sym_GT_EQ,
  [anon_sym_QMARK_QMARK] = anon_sym_QMARK_QMARK,
  [anon_sym_AMP_AMP] = anon_sym_AMP_AMP,
  [anon_sym_PIPE_PIPE] = anon_sym_PIPE_PIPE,
  [anon_sym_LT] = anon_sym_LT,
  [anon_sym_GT] = anon_sym_GT,
  [anon_sym_PIPE] = anon_sym_PIPE,
  [anon_sym_BANG] = anon_sym_BANG,
  [anon_sym_EQ] = anon_sym_EQ,
  [sym_number] = sym_number,
  [sym_qualified_identifier] = sym_qualified_identifier,
  [sym_regex] = sym_regex,
  [anon_sym_DQUOTE] = anon_sym_DQUOTE,
  [anon_sym_DQUOTE2] = anon_sym_DQUOTE,
  [sym_grant_interpolation] = sym_grant_interpolation,
  [sym__string_piece] = sym__string_piece,
  [sym_triple_string] = sym_triple_string,
  [sym__quote_body] = sym__quote_body,
  [sym__quote_body_immediate] = sym__quote_body_immediate,
  [anon_sym_SQUOTE_SQUOTE_SQUOTE] = anon_sym_SQUOTE_SQUOTE_SQUOTE,
  [anon_sym_SQUOTE_SQUOTE_SQUOTE2] = anon_sym_SQUOTE_SQUOTE_SQUOTE,
  [sym_tag_word] = sym_tag_word,
  [sym_fence_content] = sym_fence_content,
  [sym_source_file] = sym_source_file,
  [sym__token] = sym__token,
  [sym_operator] = sym_operator,
  [sym_string] = sym_string,
  [sym_quote_script] = sym_quote_script,
  [sym_fenced_block] = sym_fenced_block,
  [sym__script_tag] = sym__script_tag,
  [aux_sym_source_file_repeat1] = aux_sym_source_file_repeat1,
  [aux_sym_string_repeat1] = aux_sym_string_repeat1,
};

static const TSSymbolMetadata ts_symbol_metadata[] = {
  [ts_builtin_sym_end] = {
    .visible = false,
    .named = true,
  },
  [sym_identifier] = {
    .visible = true,
    .named = true,
  },
  [anon_sym_import] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_export] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_as] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_config] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_channel] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_script] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_def] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_test] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_use] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_env] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_type] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_const] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_prompt] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_log] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_logerr] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_logwarn] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_fail] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_return] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_send] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_recover] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_catch] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_stdin] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_if] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_else] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_for] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_in] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_match] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_async] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_returns] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_not] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_fold] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_mock] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_allow_failure] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_expect_contain] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_expect_not_contain] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_expect_equal] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_true] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_false] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_LBRACE] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_RBRACE] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_LPAREN] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_RPAREN] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_LBRACK] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_RBRACK] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_DOT] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_COMMA] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_COLON] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_QMARK] = {
    .visible = true,
    .named = false,
  },
  [sym_comment] = {
    .visible = true,
    .named = true,
  },
  [anon_sym_DASH_GT] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_EQ_GT] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_EQ_EQ] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_BANG_EQ] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_EQ_TILDE] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_BANG_TILDE] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_LT_EQ] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_GT_EQ] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_QMARK_QMARK] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_AMP_AMP] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_PIPE_PIPE] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_LT] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_GT] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_PIPE] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_BANG] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_EQ] = {
    .visible = true,
    .named = false,
  },
  [sym_number] = {
    .visible = true,
    .named = true,
  },
  [sym_qualified_identifier] = {
    .visible = true,
    .named = true,
  },
  [sym_regex] = {
    .visible = true,
    .named = true,
  },
  [anon_sym_DQUOTE] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_DQUOTE2] = {
    .visible = true,
    .named = false,
  },
  [sym_grant_interpolation] = {
    .visible = true,
    .named = true,
  },
  [sym__string_piece] = {
    .visible = false,
    .named = true,
  },
  [sym_triple_string] = {
    .visible = true,
    .named = true,
  },
  [sym__quote_body] = {
    .visible = false,
    .named = true,
  },
  [sym__quote_body_immediate] = {
    .visible = false,
    .named = true,
  },
  [anon_sym_SQUOTE_SQUOTE_SQUOTE] = {
    .visible = true,
    .named = false,
  },
  [anon_sym_SQUOTE_SQUOTE_SQUOTE2] = {
    .visible = true,
    .named = false,
  },
  [sym_tag_word] = {
    .visible = true,
    .named = true,
  },
  [sym_fence_content] = {
    .visible = true,
    .named = true,
  },
  [sym_source_file] = {
    .visible = true,
    .named = true,
  },
  [sym__token] = {
    .visible = false,
    .named = true,
  },
  [sym_operator] = {
    .visible = true,
    .named = true,
  },
  [sym_string] = {
    .visible = true,
    .named = true,
  },
  [sym_quote_script] = {
    .visible = true,
    .named = true,
  },
  [sym_fenced_block] = {
    .visible = true,
    .named = true,
  },
  [sym__script_tag] = {
    .visible = false,
    .named = true,
  },
  [aux_sym_source_file_repeat1] = {
    .visible = false,
    .named = false,
  },
  [aux_sym_string_repeat1] = {
    .visible = false,
    .named = false,
  },
};

enum ts_field_identifiers {
  field_body = 1,
  field_language = 2,
};

static const char * const ts_field_names[] = {
  [0] = NULL,
  [field_body] = "body",
  [field_language] = "language",
};

static const TSFieldMapSlice ts_field_map_slices[PRODUCTION_ID_COUNT] = {
  [2] = {.index = 0, .length = 1},
  [3] = {.index = 1, .length = 1},
  [4] = {.index = 2, .length = 2},
};

static const TSFieldMapEntry ts_field_map_entries[] = {
  [0] =
    {field_language, 0},
  [1] =
    {field_body, 1},
  [2] =
    {field_body, 2},
    {field_language, 0},
};

static const TSSymbol ts_alias_sequences[PRODUCTION_ID_COUNT][MAX_ALIAS_SEQUENCE_LENGTH] = {
  [0] = {0},
  [1] = {
    [0] = sym_tag_word,
  },
};

static const uint16_t ts_non_terminal_alias_map[] = {
  0,
};

static const TSStateId ts_primary_state_ids[STATE_COUNT] = {
  [0] = 0,
  [1] = 1,
  [2] = 2,
  [3] = 3,
  [4] = 4,
  [5] = 5,
  [6] = 6,
  [7] = 7,
  [8] = 8,
  [9] = 9,
  [10] = 10,
  [11] = 11,
  [12] = 12,
  [13] = 13,
  [14] = 14,
  [15] = 15,
  [16] = 16,
  [17] = 17,
  [18] = 18,
  [19] = 19,
  [20] = 20,
  [21] = 21,
  [22] = 22,
  [23] = 23,
};

static bool ts_lex(TSLexer *lexer, TSStateId state) {
  START_LEXER();
  eof = lexer->eof(lexer);
  switch (state) {
    case 0:
      if (eof) ADVANCE(45);
      ADVANCE_MAP(
        '!', 71,
        '"', 80,
        '#', 56,
        '$', 32,
        '&', 15,
        '\'', 17,
        '(', 48,
        ')', 49,
        ',', 53,
        '-', 27,
        '.', 52,
        '/', 38,
        ':', 54,
        '<', 68,
        '=', 72,
        '>', 69,
        '?', 55,
        '[', 50,
        ']', 51,
        '{', 46,
        '|', 70,
        '}', 47,
      );
      if (('\t' <= lookahead && lookahead <= '\r') ||
          lookahead == ' ') SKIP(42);
      if (('0' <= lookahead && lookahead <= '9')) ADVANCE(73);
      if (('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(75);
      END_STATE();
    case 1:
      if (lookahead == '"') ADVANCE(80);
      if (lookahead == '$') ADVANCE(84);
      if (lookahead == '\\') ADVANCE(39);
      if (lookahead != 0) ADVANCE(83);
      END_STATE();
    case 2:
      if (lookahead == '"') ADVANCE(14);
      END_STATE();
    case 3:
      if (lookahead == '"') ADVANCE(85);
      if (lookahead != 0) ADVANCE(14);
      END_STATE();
    case 4:
      if (lookahead == '"') ADVANCE(12);
      if (lookahead == '.') ADVANCE(10);
      if (lookahead == '}') ADVANCE(82);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(11);
      END_STATE();
    case 5:
      if (lookahead == '"') ADVANCE(12);
      if (lookahead == 'h') ADVANCE(6);
      if (lookahead == '}') ADVANCE(82);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(11);
      END_STATE();
    case 6:
      if (lookahead == '"') ADVANCE(12);
      if (lookahead == 'o') ADVANCE(7);
      if (lookahead == '}') ADVANCE(82);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(11);
      END_STATE();
    case 7:
      if (lookahead == '"') ADVANCE(12);
      if (lookahead == 's') ADVANCE(8);
      if (lookahead == '}') ADVANCE(82);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(11);
      END_STATE();
    case 8:
      if (lookahead == '"') ADVANCE(12);
      if (lookahead == 't') ADVANCE(4);
      if (lookahead == '}') ADVANCE(82);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(11);
      END_STATE();
    case 9:
      if (lookahead == '"') ADVANCE(12);
      if (lookahead == '}') ADVANCE(81);
      if (('0' <= lookahead && lookahead <= '9') ||
          ('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(9);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(11);
      END_STATE();
    case 10:
      if (lookahead == '"') ADVANCE(12);
      if (lookahead == '}') ADVANCE(82);
      if (('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(9);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(11);
      END_STATE();
    case 11:
      if (lookahead == '"') ADVANCE(12);
      if (lookahead == '}') ADVANCE(82);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(11);
      END_STATE();
    case 12:
      if (lookahead == '"') ADVANCE(11);
      if (lookahead == '\\') ADVANCE(40);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(12);
      END_STATE();
    case 13:
      if (lookahead == '"') ADVANCE(3);
      if (lookahead != 0) ADVANCE(14);
      END_STATE();
    case 14:
      if (lookahead == '"') ADVANCE(13);
      if (lookahead != 0) ADVANCE(14);
      END_STATE();
    case 15:
      if (lookahead == '&') ADVANCE(66);
      END_STATE();
    case 16:
      if (lookahead == '\'') ADVANCE(17);
      END_STATE();
    case 17:
      if (lookahead == '\'') ADVANCE(89);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(18);
      END_STATE();
    case 18:
      if (lookahead == '\'') ADVANCE(88);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(18);
      END_STATE();
    case 19:
      if (lookahead == '\'') ADVANCE(87);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(21);
      END_STATE();
    case 20:
      if (lookahead == '\'') ADVANCE(90);
      if (lookahead != 0) ADVANCE(94);
      END_STATE();
    case 21:
      if (lookahead == '\'') ADVANCE(86);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(21);
      END_STATE();
    case 22:
      if (lookahead == '\'') ADVANCE(24);
      if (('\t' <= lookahead && lookahead <= '\r') ||
          lookahead == ' ') ADVANCE(93);
      if (lookahead != 0) ADVANCE(94);
      END_STATE();
    case 23:
      if (lookahead == '\'') ADVANCE(41);
      if (lookahead != 0) ADVANCE(94);
      END_STATE();
    case 24:
      if (lookahead == '\'') ADVANCE(20);
      if (lookahead != 0) ADVANCE(94);
      END_STATE();
    case 25:
      if (lookahead == '.') ADVANCE(36);
      END_STATE();
    case 26:
      if (lookahead == '/') ADVANCE(77);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(26);
      END_STATE();
    case 27:
      if (lookahead == '>') ADVANCE(57);
      if (('0' <= lookahead && lookahead <= '9')) ADVANCE(73);
      END_STATE();
    case 28:
      if (lookahead == 'h') ADVANCE(29);
      END_STATE();
    case 29:
      if (lookahead == 'o') ADVANCE(30);
      END_STATE();
    case 30:
      if (lookahead == 's') ADVANCE(31);
      END_STATE();
    case 31:
      if (lookahead == 't') ADVANCE(25);
      END_STATE();
    case 32:
      if (lookahead == '{') ADVANCE(28);
      END_STATE();
    case 33:
      if (lookahead == '}') ADVANCE(81);
      if (('0' <= lookahead && lookahead <= '9') ||
          ('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(33);
      END_STATE();
    case 34:
      if (('0' <= lookahead && lookahead <= '9')) ADVANCE(74);
      END_STATE();
    case 35:
      if (('0' <= lookahead && lookahead <= '9')) ADVANCE(92);
      if (('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(76);
      END_STATE();
    case 36:
      if (('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(33);
      END_STATE();
    case 37:
      if (('0' <= lookahead && lookahead <= '9') ||
          ('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(92);
      END_STATE();
    case 38:
      if (lookahead != 0 &&
          lookahead != '\n' &&
          lookahead != '/') ADVANCE(26);
      END_STATE();
    case 39:
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(83);
      END_STATE();
    case 40:
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(12);
      END_STATE();
    case 41:
      if (lookahead != 0 &&
          lookahead != '\'') ADVANCE(94);
      END_STATE();
    case 42:
      if (eof) ADVANCE(45);
      ADVANCE_MAP(
        '!', 71,
        '"', 78,
        '#', 56,
        '&', 15,
        '\'', 19,
        '(', 48,
        ')', 49,
        ',', 53,
        '-', 27,
        '.', 52,
        '/', 38,
        ':', 54,
        '<', 68,
        '=', 72,
        '>', 69,
        '?', 55,
        '[', 50,
        ']', 51,
        '{', 46,
        '|', 70,
        '}', 47,
      );
      if (('\t' <= lookahead && lookahead <= '\r') ||
          lookahead == ' ') SKIP(42);
      if (('0' <= lookahead && lookahead <= '9')) ADVANCE(73);
      if (('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(75);
      END_STATE();
    case 43:
      if (eof) ADVANCE(45);
      ADVANCE_MAP(
        '!', 71,
        '"', 79,
        '#', 56,
        '&', 15,
        '\'', 17,
        '(', 48,
        ')', 49,
        ',', 53,
        '-', 27,
        '.', 52,
        '/', 38,
        ':', 54,
        '<', 68,
        '=', 72,
        '>', 69,
        '?', 55,
        '[', 50,
        ']', 51,
        '{', 46,
        '|', 70,
        '}', 47,
      );
      if (('\t' <= lookahead && lookahead <= '\r') ||
          lookahead == ' ') SKIP(44);
      if (('0' <= lookahead && lookahead <= '9')) ADVANCE(73);
      if (('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(75);
      END_STATE();
    case 44:
      if (eof) ADVANCE(45);
      ADVANCE_MAP(
        '!', 71,
        '"', 79,
        '#', 56,
        '&', 15,
        '\'', 19,
        '(', 48,
        ')', 49,
        ',', 53,
        '-', 27,
        '.', 52,
        '/', 38,
        ':', 54,
        '<', 68,
        '=', 72,
        '>', 69,
        '?', 55,
        '[', 50,
        ']', 51,
        '{', 46,
        '|', 70,
        '}', 47,
      );
      if (('\t' <= lookahead && lookahead <= '\r') ||
          lookahead == ' ') SKIP(44);
      if (('0' <= lookahead && lookahead <= '9')) ADVANCE(73);
      if (('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(75);
      END_STATE();
    case 45:
      ACCEPT_TOKEN(ts_builtin_sym_end);
      END_STATE();
    case 46:
      ACCEPT_TOKEN(anon_sym_LBRACE);
      END_STATE();
    case 47:
      ACCEPT_TOKEN(anon_sym_RBRACE);
      END_STATE();
    case 48:
      ACCEPT_TOKEN(anon_sym_LPAREN);
      END_STATE();
    case 49:
      ACCEPT_TOKEN(anon_sym_RPAREN);
      END_STATE();
    case 50:
      ACCEPT_TOKEN(anon_sym_LBRACK);
      END_STATE();
    case 51:
      ACCEPT_TOKEN(anon_sym_RBRACK);
      END_STATE();
    case 52:
      ACCEPT_TOKEN(anon_sym_DOT);
      END_STATE();
    case 53:
      ACCEPT_TOKEN(anon_sym_COMMA);
      END_STATE();
    case 54:
      ACCEPT_TOKEN(anon_sym_COLON);
      END_STATE();
    case 55:
      ACCEPT_TOKEN(anon_sym_QMARK);
      if (lookahead == '?') ADVANCE(65);
      END_STATE();
    case 56:
      ACCEPT_TOKEN(sym_comment);
      if (lookahead != 0 &&
          lookahead != '\n') ADVANCE(56);
      END_STATE();
    case 57:
      ACCEPT_TOKEN(anon_sym_DASH_GT);
      END_STATE();
    case 58:
      ACCEPT_TOKEN(anon_sym_EQ_GT);
      END_STATE();
    case 59:
      ACCEPT_TOKEN(anon_sym_EQ_EQ);
      END_STATE();
    case 60:
      ACCEPT_TOKEN(anon_sym_BANG_EQ);
      END_STATE();
    case 61:
      ACCEPT_TOKEN(anon_sym_EQ_TILDE);
      END_STATE();
    case 62:
      ACCEPT_TOKEN(anon_sym_BANG_TILDE);
      END_STATE();
    case 63:
      ACCEPT_TOKEN(anon_sym_LT_EQ);
      END_STATE();
    case 64:
      ACCEPT_TOKEN(anon_sym_GT_EQ);
      END_STATE();
    case 65:
      ACCEPT_TOKEN(anon_sym_QMARK_QMARK);
      END_STATE();
    case 66:
      ACCEPT_TOKEN(anon_sym_AMP_AMP);
      END_STATE();
    case 67:
      ACCEPT_TOKEN(anon_sym_PIPE_PIPE);
      END_STATE();
    case 68:
      ACCEPT_TOKEN(anon_sym_LT);
      if (lookahead == '=') ADVANCE(63);
      END_STATE();
    case 69:
      ACCEPT_TOKEN(anon_sym_GT);
      if (lookahead == '=') ADVANCE(64);
      END_STATE();
    case 70:
      ACCEPT_TOKEN(anon_sym_PIPE);
      if (lookahead == '|') ADVANCE(67);
      END_STATE();
    case 71:
      ACCEPT_TOKEN(anon_sym_BANG);
      if (lookahead == '=') ADVANCE(60);
      if (lookahead == '~') ADVANCE(62);
      END_STATE();
    case 72:
      ACCEPT_TOKEN(anon_sym_EQ);
      if (lookahead == '=') ADVANCE(59);
      if (lookahead == '>') ADVANCE(58);
      if (lookahead == '~') ADVANCE(61);
      END_STATE();
    case 73:
      ACCEPT_TOKEN(sym_number);
      if (lookahead == '.') ADVANCE(34);
      if (('0' <= lookahead && lookahead <= '9')) ADVANCE(73);
      END_STATE();
    case 74:
      ACCEPT_TOKEN(sym_number);
      if (('0' <= lookahead && lookahead <= '9')) ADVANCE(74);
      END_STATE();
    case 75:
      ACCEPT_TOKEN(sym_identifier);
      if (lookahead == '-') ADVANCE(37);
      if (lookahead == '.') ADVANCE(35);
      if (('0' <= lookahead && lookahead <= '9') ||
          ('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(75);
      END_STATE();
    case 76:
      ACCEPT_TOKEN(sym_qualified_identifier);
      if (lookahead == '-') ADVANCE(37);
      if (lookahead == '.') ADVANCE(35);
      if (('0' <= lookahead && lookahead <= '9') ||
          ('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(76);
      END_STATE();
    case 77:
      ACCEPT_TOKEN(sym_regex);
      END_STATE();
    case 78:
      ACCEPT_TOKEN(anon_sym_DQUOTE);
      END_STATE();
    case 79:
      ACCEPT_TOKEN(anon_sym_DQUOTE);
      if (lookahead == '"') ADVANCE(2);
      END_STATE();
    case 80:
      ACCEPT_TOKEN(anon_sym_DQUOTE2);
      END_STATE();
    case 81:
      ACCEPT_TOKEN(sym_grant_interpolation);
      END_STATE();
    case 82:
      ACCEPT_TOKEN(sym__string_piece);
      END_STATE();
    case 83:
      ACCEPT_TOKEN(sym__string_piece);
      if (lookahead == '\\') ADVANCE(39);
      if (lookahead != 0 &&
          lookahead != '"' &&
          lookahead != '$') ADVANCE(83);
      END_STATE();
    case 84:
      ACCEPT_TOKEN(sym__string_piece);
      if (lookahead == '{') ADVANCE(5);
      END_STATE();
    case 85:
      ACCEPT_TOKEN(sym_triple_string);
      END_STATE();
    case 86:
      ACCEPT_TOKEN(sym__quote_body);
      END_STATE();
    case 87:
      ACCEPT_TOKEN(sym__quote_body);
      if (lookahead == '\'') ADVANCE(90);
      END_STATE();
    case 88:
      ACCEPT_TOKEN(sym__quote_body_immediate);
      END_STATE();
    case 89:
      ACCEPT_TOKEN(sym__quote_body_immediate);
      if (lookahead == '\'') ADVANCE(91);
      END_STATE();
    case 90:
      ACCEPT_TOKEN(anon_sym_SQUOTE_SQUOTE_SQUOTE);
      END_STATE();
    case 91:
      ACCEPT_TOKEN(anon_sym_SQUOTE_SQUOTE_SQUOTE2);
      END_STATE();
    case 92:
      ACCEPT_TOKEN(sym_tag_word);
      if (lookahead == '-' ||
          lookahead == '.') ADVANCE(37);
      if (('0' <= lookahead && lookahead <= '9') ||
          ('A' <= lookahead && lookahead <= 'Z') ||
          lookahead == '_' ||
          ('a' <= lookahead && lookahead <= 'z')) ADVANCE(92);
      END_STATE();
    case 93:
      ACCEPT_TOKEN(sym_fence_content);
      if (lookahead == '\'') ADVANCE(24);
      if (('\t' <= lookahead && lookahead <= '\r') ||
          lookahead == ' ') ADVANCE(93);
      if (lookahead != 0) ADVANCE(94);
      END_STATE();
    case 94:
      ACCEPT_TOKEN(sym_fence_content);
      if (lookahead == '\'') ADVANCE(23);
      if (lookahead != 0) ADVANCE(94);
      END_STATE();
    default:
      return false;
  }
}

static bool ts_lex_keywords(TSLexer *lexer, TSStateId state) {
  START_LEXER();
  eof = lexer->eof(lexer);
  switch (state) {
    case 0:
      ADVANCE_MAP(
        'a', 1,
        'c', 2,
        'd', 3,
        'e', 4,
        'f', 5,
        'i', 6,
        'l', 7,
        'm', 8,
        'n', 9,
        'p', 10,
        'r', 11,
        's', 12,
        't', 13,
        'u', 14,
      );
      if (('\t' <= lookahead && lookahead <= '\r') ||
          lookahead == ' ') SKIP(0);
      END_STATE();
    case 1:
      if (lookahead == 'l') ADVANCE(15);
      if (lookahead == 's') ADVANCE(16);
      END_STATE();
    case 2:
      if (lookahead == 'a') ADVANCE(17);
      if (lookahead == 'h') ADVANCE(18);
      if (lookahead == 'o') ADVANCE(19);
      END_STATE();
    case 3:
      if (lookahead == 'e') ADVANCE(20);
      END_STATE();
    case 4:
      if (lookahead == 'l') ADVANCE(21);
      if (lookahead == 'n') ADVANCE(22);
      if (lookahead == 'x') ADVANCE(23);
      END_STATE();
    case 5:
      if (lookahead == 'a') ADVANCE(24);
      if (lookahead == 'o') ADVANCE(25);
      END_STATE();
    case 6:
      if (lookahead == 'f') ADVANCE(26);
      if (lookahead == 'm') ADVANCE(27);
      if (lookahead == 'n') ADVANCE(28);
      END_STATE();
    case 7:
      if (lookahead == 'o') ADVANCE(29);
      END_STATE();
    case 8:
      if (lookahead == 'a') ADVANCE(30);
      if (lookahead == 'o') ADVANCE(31);
      END_STATE();
    case 9:
      if (lookahead == 'o') ADVANCE(32);
      END_STATE();
    case 10:
      if (lookahead == 'r') ADVANCE(33);
      END_STATE();
    case 11:
      if (lookahead == 'e') ADVANCE(34);
      END_STATE();
    case 12:
      if (lookahead == 'c') ADVANCE(35);
      if (lookahead == 'e') ADVANCE(36);
      if (lookahead == 't') ADVANCE(37);
      END_STATE();
    case 13:
      if (lookahead == 'e') ADVANCE(38);
      if (lookahead == 'r') ADVANCE(39);
      if (lookahead == 'y') ADVANCE(40);
      END_STATE();
    case 14:
      if (lookahead == 's') ADVANCE(41);
      END_STATE();
    case 15:
      if (lookahead == 'l') ADVANCE(42);
      END_STATE();
    case 16:
      ACCEPT_TOKEN(anon_sym_as);
      if (lookahead == 'y') ADVANCE(43);
      END_STATE();
    case 17:
      if (lookahead == 't') ADVANCE(44);
      END_STATE();
    case 18:
      if (lookahead == 'a') ADVANCE(45);
      END_STATE();
    case 19:
      if (lookahead == 'n') ADVANCE(46);
      END_STATE();
    case 20:
      if (lookahead == 'f') ADVANCE(47);
      END_STATE();
    case 21:
      if (lookahead == 's') ADVANCE(48);
      END_STATE();
    case 22:
      if (lookahead == 'v') ADVANCE(49);
      END_STATE();
    case 23:
      if (lookahead == 'p') ADVANCE(50);
      END_STATE();
    case 24:
      if (lookahead == 'i') ADVANCE(51);
      if (lookahead == 'l') ADVANCE(52);
      END_STATE();
    case 25:
      if (lookahead == 'l') ADVANCE(53);
      if (lookahead == 'r') ADVANCE(54);
      END_STATE();
    case 26:
      ACCEPT_TOKEN(anon_sym_if);
      END_STATE();
    case 27:
      if (lookahead == 'p') ADVANCE(55);
      END_STATE();
    case 28:
      ACCEPT_TOKEN(anon_sym_in);
      END_STATE();
    case 29:
      if (lookahead == 'g') ADVANCE(56);
      END_STATE();
    case 30:
      if (lookahead == 't') ADVANCE(57);
      END_STATE();
    case 31:
      if (lookahead == 'c') ADVANCE(58);
      END_STATE();
    case 32:
      if (lookahead == 't') ADVANCE(59);
      END_STATE();
    case 33:
      if (lookahead == 'o') ADVANCE(60);
      END_STATE();
    case 34:
      if (lookahead == 'c') ADVANCE(61);
      if (lookahead == 't') ADVANCE(62);
      END_STATE();
    case 35:
      if (lookahead == 'r') ADVANCE(63);
      END_STATE();
    case 36:
      if (lookahead == 'n') ADVANCE(64);
      END_STATE();
    case 37:
      if (lookahead == 'd') ADVANCE(65);
      END_STATE();
    case 38:
      if (lookahead == 's') ADVANCE(66);
      END_STATE();
    case 39:
      if (lookahead == 'u') ADVANCE(67);
      END_STATE();
    case 40:
      if (lookahead == 'p') ADVANCE(68);
      END_STATE();
    case 41:
      if (lookahead == 'e') ADVANCE(69);
      END_STATE();
    case 42:
      if (lookahead == 'o') ADVANCE(70);
      END_STATE();
    case 43:
      if (lookahead == 'n') ADVANCE(71);
      END_STATE();
    case 44:
      if (lookahead == 'c') ADVANCE(72);
      END_STATE();
    case 45:
      if (lookahead == 'n') ADVANCE(73);
      END_STATE();
    case 46:
      if (lookahead == 'f') ADVANCE(74);
      if (lookahead == 's') ADVANCE(75);
      END_STATE();
    case 47:
      ACCEPT_TOKEN(anon_sym_def);
      END_STATE();
    case 48:
      if (lookahead == 'e') ADVANCE(76);
      END_STATE();
    case 49:
      ACCEPT_TOKEN(anon_sym_env);
      END_STATE();
    case 50:
      if (lookahead == 'e') ADVANCE(77);
      if (lookahead == 'o') ADVANCE(78);
      END_STATE();
    case 51:
      if (lookahead == 'l') ADVANCE(79);
      END_STATE();
    case 52:
      if (lookahead == 's') ADVANCE(80);
      END_STATE();
    case 53:
      if (lookahead == 'd') ADVANCE(81);
      END_STATE();
    case 54:
      ACCEPT_TOKEN(anon_sym_for);
      END_STATE();
    case 55:
      if (lookahead == 'o') ADVANCE(82);
      END_STATE();
    case 56:
      ACCEPT_TOKEN(anon_sym_log);
      if (lookahead == 'e') ADVANCE(83);
      if (lookahead == 'w') ADVANCE(84);
      END_STATE();
    case 57:
      if (lookahead == 'c') ADVANCE(85);
      END_STATE();
    case 58:
      if (lookahead == 'k') ADVANCE(86);
      END_STATE();
    case 59:
      ACCEPT_TOKEN(anon_sym_not);
      END_STATE();
    case 60:
      if (lookahead == 'm') ADVANCE(87);
      END_STATE();
    case 61:
      if (lookahead == 'o') ADVANCE(88);
      END_STATE();
    case 62:
      if (lookahead == 'u') ADVANCE(89);
      END_STATE();
    case 63:
      if (lookahead == 'i') ADVANCE(90);
      END_STATE();
    case 64:
      if (lookahead == 'd') ADVANCE(91);
      END_STATE();
    case 65:
      if (lookahead == 'i') ADVANCE(92);
      END_STATE();
    case 66:
      if (lookahead == 't') ADVANCE(93);
      END_STATE();
    case 67:
      if (lookahead == 'e') ADVANCE(94);
      END_STATE();
    case 68:
      if (lookahead == 'e') ADVANCE(95);
      END_STATE();
    case 69:
      ACCEPT_TOKEN(anon_sym_use);
      END_STATE();
    case 70:
      if (lookahead == 'w') ADVANCE(96);
      END_STATE();
    case 71:
      if (lookahead == 'c') ADVANCE(97);
      END_STATE();
    case 72:
      if (lookahead == 'h') ADVANCE(98);
      END_STATE();
    case 73:
      if (lookahead == 'n') ADVANCE(99);
      END_STATE();
    case 74:
      if (lookahead == 'i') ADVANCE(100);
      END_STATE();
    case 75:
      if (lookahead == 't') ADVANCE(101);
      END_STATE();
    case 76:
      ACCEPT_TOKEN(anon_sym_else);
      END_STATE();
    case 77:
      if (lookahead == 'c') ADVANCE(102);
      END_STATE();
    case 78:
      if (lookahead == 'r') ADVANCE(103);
      END_STATE();
    case 79:
      ACCEPT_TOKEN(anon_sym_fail);
      END_STATE();
    case 80:
      if (lookahead == 'e') ADVANCE(104);
      END_STATE();
    case 81:
      ACCEPT_TOKEN(anon_sym_fold);
      END_STATE();
    case 82:
      if (lookahead == 'r') ADVANCE(105);
      END_STATE();
    case 83:
      if (lookahead == 'r') ADVANCE(106);
      END_STATE();
    case 84:
      if (lookahead == 'a') ADVANCE(107);
      END_STATE();
    case 85:
      if (lookahead == 'h') ADVANCE(108);
      END_STATE();
    case 86:
      ACCEPT_TOKEN(anon_sym_mock);
      END_STATE();
    case 87:
      if (lookahead == 'p') ADVANCE(109);
      END_STATE();
    case 88:
      if (lookahead == 'v') ADVANCE(110);
      END_STATE();
    case 89:
      if (lookahead == 'r') ADVANCE(111);
      END_STATE();
    case 90:
      if (lookahead == 'p') ADVANCE(112);
      END_STATE();
    case 91:
      ACCEPT_TOKEN(anon_sym_send);
      END_STATE();
    case 92:
      if (lookahead == 'n') ADVANCE(113);
      END_STATE();
    case 93:
      ACCEPT_TOKEN(anon_sym_test);
      END_STATE();
    case 94:
      ACCEPT_TOKEN(anon_sym_true);
      END_STATE();
    case 95:
      ACCEPT_TOKEN(anon_sym_type);
      END_STATE();
    case 96:
      if (lookahead == '_') ADVANCE(114);
      END_STATE();
    case 97:
      ACCEPT_TOKEN(anon_sym_async);
      END_STATE();
    case 98:
      ACCEPT_TOKEN(anon_sym_catch);
      END_STATE();
    case 99:
      if (lookahead == 'e') ADVANCE(115);
      END_STATE();
    case 100:
      if (lookahead == 'g') ADVANCE(116);
      END_STATE();
    case 101:
      ACCEPT_TOKEN(anon_sym_const);
      END_STATE();
    case 102:
      if (lookahead == 't') ADVANCE(117);
      END_STATE();
    case 103:
      if (lookahead == 't') ADVANCE(118);
      END_STATE();
    case 104:
      ACCEPT_TOKEN(anon_sym_false);
      END_STATE();
    case 105:
      if (lookahead == 't') ADVANCE(119);
      END_STATE();
    case 106:
      if (lookahead == 'r') ADVANCE(120);
      END_STATE();
    case 107:
      if (lookahead == 'r') ADVANCE(121);
      END_STATE();
    case 108:
      ACCEPT_TOKEN(anon_sym_match);
      END_STATE();
    case 109:
      if (lookahead == 't') ADVANCE(122);
      END_STATE();
    case 110:
      if (lookahead == 'e') ADVANCE(123);
      END_STATE();
    case 111:
      if (lookahead == 'n') ADVANCE(124);
      END_STATE();
    case 112:
      if (lookahead == 't') ADVANCE(125);
      END_STATE();
    case 113:
      ACCEPT_TOKEN(anon_sym_stdin);
      END_STATE();
    case 114:
      if (lookahead == 'f') ADVANCE(126);
      END_STATE();
    case 115:
      if (lookahead == 'l') ADVANCE(127);
      END_STATE();
    case 116:
      ACCEPT_TOKEN(anon_sym_config);
      END_STATE();
    case 117:
      if (lookahead == '_') ADVANCE(128);
      END_STATE();
    case 118:
      ACCEPT_TOKEN(anon_sym_export);
      END_STATE();
    case 119:
      ACCEPT_TOKEN(anon_sym_import);
      END_STATE();
    case 120:
      ACCEPT_TOKEN(anon_sym_logerr);
      END_STATE();
    case 121:
      if (lookahead == 'n') ADVANCE(129);
      END_STATE();
    case 122:
      ACCEPT_TOKEN(anon_sym_prompt);
      END_STATE();
    case 123:
      if (lookahead == 'r') ADVANCE(130);
      END_STATE();
    case 124:
      ACCEPT_TOKEN(anon_sym_return);
      if (lookahead == 's') ADVANCE(131);
      END_STATE();
    case 125:
      ACCEPT_TOKEN(anon_sym_script);
      END_STATE();
    case 126:
      if (lookahead == 'a') ADVANCE(132);
      END_STATE();
    case 127:
      ACCEPT_TOKEN(anon_sym_channel);
      END_STATE();
    case 128:
      if (lookahead == 'c') ADVANCE(133);
      if (lookahead == 'e') ADVANCE(134);
      if (lookahead == 'n') ADVANCE(135);
      END_STATE();
    case 129:
      ACCEPT_TOKEN(anon_sym_logwarn);
      END_STATE();
    case 130:
      ACCEPT_TOKEN(anon_sym_recover);
      END_STATE();
    case 131:
      ACCEPT_TOKEN(anon_sym_returns);
      END_STATE();
    case 132:
      if (lookahead == 'i') ADVANCE(136);
      END_STATE();
    case 133:
      if (lookahead == 'o') ADVANCE(137);
      END_STATE();
    case 134:
      if (lookahead == 'q') ADVANCE(138);
      END_STATE();
    case 135:
      if (lookahead == 'o') ADVANCE(139);
      END_STATE();
    case 136:
      if (lookahead == 'l') ADVANCE(140);
      END_STATE();
    case 137:
      if (lookahead == 'n') ADVANCE(141);
      END_STATE();
    case 138:
      if (lookahead == 'u') ADVANCE(142);
      END_STATE();
    case 139:
      if (lookahead == 't') ADVANCE(143);
      END_STATE();
    case 140:
      if (lookahead == 'u') ADVANCE(144);
      END_STATE();
    case 141:
      if (lookahead == 't') ADVANCE(145);
      END_STATE();
    case 142:
      if (lookahead == 'a') ADVANCE(146);
      END_STATE();
    case 143:
      if (lookahead == '_') ADVANCE(147);
      END_STATE();
    case 144:
      if (lookahead == 'r') ADVANCE(148);
      END_STATE();
    case 145:
      if (lookahead == 'a') ADVANCE(149);
      END_STATE();
    case 146:
      if (lookahead == 'l') ADVANCE(150);
      END_STATE();
    case 147:
      if (lookahead == 'c') ADVANCE(151);
      END_STATE();
    case 148:
      if (lookahead == 'e') ADVANCE(152);
      END_STATE();
    case 149:
      if (lookahead == 'i') ADVANCE(153);
      END_STATE();
    case 150:
      ACCEPT_TOKEN(anon_sym_expect_equal);
      END_STATE();
    case 151:
      if (lookahead == 'o') ADVANCE(154);
      END_STATE();
    case 152:
      ACCEPT_TOKEN(anon_sym_allow_failure);
      END_STATE();
    case 153:
      if (lookahead == 'n') ADVANCE(155);
      END_STATE();
    case 154:
      if (lookahead == 'n') ADVANCE(156);
      END_STATE();
    case 155:
      ACCEPT_TOKEN(anon_sym_expect_contain);
      END_STATE();
    case 156:
      if (lookahead == 't') ADVANCE(157);
      END_STATE();
    case 157:
      if (lookahead == 'a') ADVANCE(158);
      END_STATE();
    case 158:
      if (lookahead == 'i') ADVANCE(159);
      END_STATE();
    case 159:
      if (lookahead == 'n') ADVANCE(160);
      END_STATE();
    case 160:
      ACCEPT_TOKEN(anon_sym_expect_not_contain);
      END_STATE();
    default:
      return false;
  }
}

static const TSLexMode ts_lex_modes[STATE_COUNT] = {
  [0] = {.lex_state = 0},
  [1] = {.lex_state = 44},
  [2] = {.lex_state = 44},
  [3] = {.lex_state = 44},
  [4] = {.lex_state = 43},
  [5] = {.lex_state = 44},
  [6] = {.lex_state = 44},
  [7] = {.lex_state = 44},
  [8] = {.lex_state = 44},
  [9] = {.lex_state = 44},
  [10] = {.lex_state = 44},
  [11] = {.lex_state = 44},
  [12] = {.lex_state = 44},
  [13] = {.lex_state = 44},
  [14] = {.lex_state = 1},
  [15] = {.lex_state = 1},
  [16] = {.lex_state = 1},
  [17] = {.lex_state = 22},
  [18] = {.lex_state = 16},
  [19] = {.lex_state = 16},
  [20] = {.lex_state = 22},
  [21] = {.lex_state = 0},
  [22] = {.lex_state = 44},
  [23] = {.lex_state = 44},
};

static const uint16_t ts_parse_table[LARGE_STATE_COUNT][SYMBOL_COUNT] = {
  [0] = {
    [ts_builtin_sym_end] = ACTIONS(1),
    [sym_identifier] = ACTIONS(1),
    [anon_sym_import] = ACTIONS(1),
    [anon_sym_export] = ACTIONS(1),
    [anon_sym_as] = ACTIONS(1),
    [anon_sym_config] = ACTIONS(1),
    [anon_sym_channel] = ACTIONS(1),
    [anon_sym_script] = ACTIONS(1),
    [anon_sym_def] = ACTIONS(1),
    [anon_sym_test] = ACTIONS(1),
    [anon_sym_use] = ACTIONS(1),
    [anon_sym_env] = ACTIONS(1),
    [anon_sym_type] = ACTIONS(1),
    [anon_sym_const] = ACTIONS(1),
    [anon_sym_prompt] = ACTIONS(1),
    [anon_sym_log] = ACTIONS(1),
    [anon_sym_logerr] = ACTIONS(1),
    [anon_sym_logwarn] = ACTIONS(1),
    [anon_sym_fail] = ACTIONS(1),
    [anon_sym_return] = ACTIONS(1),
    [anon_sym_send] = ACTIONS(1),
    [anon_sym_recover] = ACTIONS(1),
    [anon_sym_catch] = ACTIONS(1),
    [anon_sym_stdin] = ACTIONS(1),
    [anon_sym_if] = ACTIONS(1),
    [anon_sym_else] = ACTIONS(1),
    [anon_sym_for] = ACTIONS(1),
    [anon_sym_in] = ACTIONS(1),
    [anon_sym_match] = ACTIONS(1),
    [anon_sym_async] = ACTIONS(1),
    [anon_sym_returns] = ACTIONS(1),
    [anon_sym_not] = ACTIONS(1),
    [anon_sym_fold] = ACTIONS(1),
    [anon_sym_mock] = ACTIONS(1),
    [anon_sym_allow_failure] = ACTIONS(1),
    [anon_sym_expect_contain] = ACTIONS(1),
    [anon_sym_expect_not_contain] = ACTIONS(1),
    [anon_sym_expect_equal] = ACTIONS(1),
    [anon_sym_true] = ACTIONS(1),
    [anon_sym_false] = ACTIONS(1),
    [anon_sym_LBRACE] = ACTIONS(1),
    [anon_sym_RBRACE] = ACTIONS(1),
    [anon_sym_LPAREN] = ACTIONS(1),
    [anon_sym_RPAREN] = ACTIONS(1),
    [anon_sym_LBRACK] = ACTIONS(1),
    [anon_sym_RBRACK] = ACTIONS(1),
    [anon_sym_DOT] = ACTIONS(1),
    [anon_sym_COMMA] = ACTIONS(1),
    [anon_sym_COLON] = ACTIONS(1),
    [anon_sym_QMARK] = ACTIONS(1),
    [sym_comment] = ACTIONS(1),
    [anon_sym_DASH_GT] = ACTIONS(1),
    [anon_sym_EQ_GT] = ACTIONS(1),
    [anon_sym_EQ_EQ] = ACTIONS(1),
    [anon_sym_BANG_EQ] = ACTIONS(1),
    [anon_sym_EQ_TILDE] = ACTIONS(1),
    [anon_sym_BANG_TILDE] = ACTIONS(1),
    [anon_sym_LT_EQ] = ACTIONS(1),
    [anon_sym_GT_EQ] = ACTIONS(1),
    [anon_sym_QMARK_QMARK] = ACTIONS(1),
    [anon_sym_AMP_AMP] = ACTIONS(1),
    [anon_sym_PIPE_PIPE] = ACTIONS(1),
    [anon_sym_LT] = ACTIONS(1),
    [anon_sym_GT] = ACTIONS(1),
    [anon_sym_PIPE] = ACTIONS(1),
    [anon_sym_BANG] = ACTIONS(1),
    [anon_sym_EQ] = ACTIONS(1),
    [sym_number] = ACTIONS(1),
    [sym_qualified_identifier] = ACTIONS(1),
    [sym_regex] = ACTIONS(1),
    [anon_sym_DQUOTE] = ACTIONS(1),
    [anon_sym_DQUOTE2] = ACTIONS(1),
    [sym_grant_interpolation] = ACTIONS(1),
    [sym__quote_body] = ACTIONS(1),
    [sym__quote_body_immediate] = ACTIONS(1),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(1),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE2] = ACTIONS(1),
    [sym_tag_word] = ACTIONS(1),
  },
  [1] = {
    [sym_source_file] = STATE(21),
    [sym__token] = STATE(2),
    [sym_operator] = STATE(2),
    [sym_string] = STATE(2),
    [sym_quote_script] = STATE(2),
    [sym_fenced_block] = STATE(2),
    [sym__script_tag] = STATE(19),
    [aux_sym_source_file_repeat1] = STATE(2),
    [ts_builtin_sym_end] = ACTIONS(3),
    [sym_identifier] = ACTIONS(5),
    [anon_sym_import] = ACTIONS(7),
    [anon_sym_export] = ACTIONS(7),
    [anon_sym_as] = ACTIONS(7),
    [anon_sym_config] = ACTIONS(7),
    [anon_sym_channel] = ACTIONS(7),
    [anon_sym_script] = ACTIONS(7),
    [anon_sym_def] = ACTIONS(7),
    [anon_sym_test] = ACTIONS(7),
    [anon_sym_use] = ACTIONS(7),
    [anon_sym_env] = ACTIONS(7),
    [anon_sym_type] = ACTIONS(7),
    [anon_sym_const] = ACTIONS(7),
    [anon_sym_prompt] = ACTIONS(7),
    [anon_sym_log] = ACTIONS(7),
    [anon_sym_logerr] = ACTIONS(7),
    [anon_sym_logwarn] = ACTIONS(7),
    [anon_sym_fail] = ACTIONS(7),
    [anon_sym_return] = ACTIONS(7),
    [anon_sym_send] = ACTIONS(7),
    [anon_sym_recover] = ACTIONS(7),
    [anon_sym_catch] = ACTIONS(7),
    [anon_sym_stdin] = ACTIONS(7),
    [anon_sym_if] = ACTIONS(7),
    [anon_sym_else] = ACTIONS(7),
    [anon_sym_for] = ACTIONS(7),
    [anon_sym_in] = ACTIONS(7),
    [anon_sym_match] = ACTIONS(7),
    [anon_sym_async] = ACTIONS(7),
    [anon_sym_returns] = ACTIONS(7),
    [anon_sym_not] = ACTIONS(7),
    [anon_sym_fold] = ACTIONS(7),
    [anon_sym_mock] = ACTIONS(7),
    [anon_sym_allow_failure] = ACTIONS(7),
    [anon_sym_expect_contain] = ACTIONS(7),
    [anon_sym_expect_not_contain] = ACTIONS(7),
    [anon_sym_expect_equal] = ACTIONS(7),
    [anon_sym_true] = ACTIONS(7),
    [anon_sym_false] = ACTIONS(7),
    [anon_sym_LBRACE] = ACTIONS(9),
    [anon_sym_RBRACE] = ACTIONS(9),
    [anon_sym_LPAREN] = ACTIONS(9),
    [anon_sym_RPAREN] = ACTIONS(9),
    [anon_sym_LBRACK] = ACTIONS(9),
    [anon_sym_RBRACK] = ACTIONS(9),
    [anon_sym_DOT] = ACTIONS(9),
    [anon_sym_COMMA] = ACTIONS(9),
    [anon_sym_COLON] = ACTIONS(9),
    [anon_sym_QMARK] = ACTIONS(7),
    [sym_comment] = ACTIONS(9),
    [anon_sym_DASH_GT] = ACTIONS(11),
    [anon_sym_EQ_GT] = ACTIONS(11),
    [anon_sym_EQ_EQ] = ACTIONS(11),
    [anon_sym_BANG_EQ] = ACTIONS(11),
    [anon_sym_EQ_TILDE] = ACTIONS(11),
    [anon_sym_BANG_TILDE] = ACTIONS(11),
    [anon_sym_LT_EQ] = ACTIONS(11),
    [anon_sym_GT_EQ] = ACTIONS(11),
    [anon_sym_QMARK_QMARK] = ACTIONS(11),
    [anon_sym_AMP_AMP] = ACTIONS(11),
    [anon_sym_PIPE_PIPE] = ACTIONS(11),
    [anon_sym_LT] = ACTIONS(13),
    [anon_sym_GT] = ACTIONS(13),
    [anon_sym_PIPE] = ACTIONS(13),
    [anon_sym_BANG] = ACTIONS(13),
    [anon_sym_EQ] = ACTIONS(13),
    [sym_number] = ACTIONS(9),
    [sym_qualified_identifier] = ACTIONS(5),
    [sym_regex] = ACTIONS(9),
    [anon_sym_DQUOTE] = ACTIONS(15),
    [sym_triple_string] = ACTIONS(9),
    [sym__quote_body] = ACTIONS(17),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(19),
    [sym_tag_word] = ACTIONS(21),
  },
  [2] = {
    [sym__token] = STATE(3),
    [sym_operator] = STATE(3),
    [sym_string] = STATE(3),
    [sym_quote_script] = STATE(3),
    [sym_fenced_block] = STATE(3),
    [sym__script_tag] = STATE(19),
    [aux_sym_source_file_repeat1] = STATE(3),
    [ts_builtin_sym_end] = ACTIONS(23),
    [sym_identifier] = ACTIONS(5),
    [anon_sym_import] = ACTIONS(25),
    [anon_sym_export] = ACTIONS(25),
    [anon_sym_as] = ACTIONS(25),
    [anon_sym_config] = ACTIONS(25),
    [anon_sym_channel] = ACTIONS(25),
    [anon_sym_script] = ACTIONS(25),
    [anon_sym_def] = ACTIONS(25),
    [anon_sym_test] = ACTIONS(25),
    [anon_sym_use] = ACTIONS(25),
    [anon_sym_env] = ACTIONS(25),
    [anon_sym_type] = ACTIONS(25),
    [anon_sym_const] = ACTIONS(25),
    [anon_sym_prompt] = ACTIONS(25),
    [anon_sym_log] = ACTIONS(25),
    [anon_sym_logerr] = ACTIONS(25),
    [anon_sym_logwarn] = ACTIONS(25),
    [anon_sym_fail] = ACTIONS(25),
    [anon_sym_return] = ACTIONS(25),
    [anon_sym_send] = ACTIONS(25),
    [anon_sym_recover] = ACTIONS(25),
    [anon_sym_catch] = ACTIONS(25),
    [anon_sym_stdin] = ACTIONS(25),
    [anon_sym_if] = ACTIONS(25),
    [anon_sym_else] = ACTIONS(25),
    [anon_sym_for] = ACTIONS(25),
    [anon_sym_in] = ACTIONS(25),
    [anon_sym_match] = ACTIONS(25),
    [anon_sym_async] = ACTIONS(25),
    [anon_sym_returns] = ACTIONS(25),
    [anon_sym_not] = ACTIONS(25),
    [anon_sym_fold] = ACTIONS(25),
    [anon_sym_mock] = ACTIONS(25),
    [anon_sym_allow_failure] = ACTIONS(25),
    [anon_sym_expect_contain] = ACTIONS(25),
    [anon_sym_expect_not_contain] = ACTIONS(25),
    [anon_sym_expect_equal] = ACTIONS(25),
    [anon_sym_true] = ACTIONS(25),
    [anon_sym_false] = ACTIONS(25),
    [anon_sym_LBRACE] = ACTIONS(27),
    [anon_sym_RBRACE] = ACTIONS(27),
    [anon_sym_LPAREN] = ACTIONS(27),
    [anon_sym_RPAREN] = ACTIONS(27),
    [anon_sym_LBRACK] = ACTIONS(27),
    [anon_sym_RBRACK] = ACTIONS(27),
    [anon_sym_DOT] = ACTIONS(27),
    [anon_sym_COMMA] = ACTIONS(27),
    [anon_sym_COLON] = ACTIONS(27),
    [anon_sym_QMARK] = ACTIONS(25),
    [sym_comment] = ACTIONS(27),
    [anon_sym_DASH_GT] = ACTIONS(11),
    [anon_sym_EQ_GT] = ACTIONS(11),
    [anon_sym_EQ_EQ] = ACTIONS(11),
    [anon_sym_BANG_EQ] = ACTIONS(11),
    [anon_sym_EQ_TILDE] = ACTIONS(11),
    [anon_sym_BANG_TILDE] = ACTIONS(11),
    [anon_sym_LT_EQ] = ACTIONS(11),
    [anon_sym_GT_EQ] = ACTIONS(11),
    [anon_sym_QMARK_QMARK] = ACTIONS(11),
    [anon_sym_AMP_AMP] = ACTIONS(11),
    [anon_sym_PIPE_PIPE] = ACTIONS(11),
    [anon_sym_LT] = ACTIONS(13),
    [anon_sym_GT] = ACTIONS(13),
    [anon_sym_PIPE] = ACTIONS(13),
    [anon_sym_BANG] = ACTIONS(13),
    [anon_sym_EQ] = ACTIONS(13),
    [sym_number] = ACTIONS(27),
    [sym_qualified_identifier] = ACTIONS(5),
    [sym_regex] = ACTIONS(27),
    [anon_sym_DQUOTE] = ACTIONS(15),
    [sym_triple_string] = ACTIONS(27),
    [sym__quote_body] = ACTIONS(17),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(19),
    [sym_tag_word] = ACTIONS(21),
  },
  [3] = {
    [sym__token] = STATE(3),
    [sym_operator] = STATE(3),
    [sym_string] = STATE(3),
    [sym_quote_script] = STATE(3),
    [sym_fenced_block] = STATE(3),
    [sym__script_tag] = STATE(19),
    [aux_sym_source_file_repeat1] = STATE(3),
    [ts_builtin_sym_end] = ACTIONS(29),
    [sym_identifier] = ACTIONS(31),
    [anon_sym_import] = ACTIONS(34),
    [anon_sym_export] = ACTIONS(34),
    [anon_sym_as] = ACTIONS(34),
    [anon_sym_config] = ACTIONS(34),
    [anon_sym_channel] = ACTIONS(34),
    [anon_sym_script] = ACTIONS(34),
    [anon_sym_def] = ACTIONS(34),
    [anon_sym_test] = ACTIONS(34),
    [anon_sym_use] = ACTIONS(34),
    [anon_sym_env] = ACTIONS(34),
    [anon_sym_type] = ACTIONS(34),
    [anon_sym_const] = ACTIONS(34),
    [anon_sym_prompt] = ACTIONS(34),
    [anon_sym_log] = ACTIONS(34),
    [anon_sym_logerr] = ACTIONS(34),
    [anon_sym_logwarn] = ACTIONS(34),
    [anon_sym_fail] = ACTIONS(34),
    [anon_sym_return] = ACTIONS(34),
    [anon_sym_send] = ACTIONS(34),
    [anon_sym_recover] = ACTIONS(34),
    [anon_sym_catch] = ACTIONS(34),
    [anon_sym_stdin] = ACTIONS(34),
    [anon_sym_if] = ACTIONS(34),
    [anon_sym_else] = ACTIONS(34),
    [anon_sym_for] = ACTIONS(34),
    [anon_sym_in] = ACTIONS(34),
    [anon_sym_match] = ACTIONS(34),
    [anon_sym_async] = ACTIONS(34),
    [anon_sym_returns] = ACTIONS(34),
    [anon_sym_not] = ACTIONS(34),
    [anon_sym_fold] = ACTIONS(34),
    [anon_sym_mock] = ACTIONS(34),
    [anon_sym_allow_failure] = ACTIONS(34),
    [anon_sym_expect_contain] = ACTIONS(34),
    [anon_sym_expect_not_contain] = ACTIONS(34),
    [anon_sym_expect_equal] = ACTIONS(34),
    [anon_sym_true] = ACTIONS(34),
    [anon_sym_false] = ACTIONS(34),
    [anon_sym_LBRACE] = ACTIONS(37),
    [anon_sym_RBRACE] = ACTIONS(37),
    [anon_sym_LPAREN] = ACTIONS(37),
    [anon_sym_RPAREN] = ACTIONS(37),
    [anon_sym_LBRACK] = ACTIONS(37),
    [anon_sym_RBRACK] = ACTIONS(37),
    [anon_sym_DOT] = ACTIONS(37),
    [anon_sym_COMMA] = ACTIONS(37),
    [anon_sym_COLON] = ACTIONS(37),
    [anon_sym_QMARK] = ACTIONS(34),
    [sym_comment] = ACTIONS(37),
    [anon_sym_DASH_GT] = ACTIONS(40),
    [anon_sym_EQ_GT] = ACTIONS(40),
    [anon_sym_EQ_EQ] = ACTIONS(40),
    [anon_sym_BANG_EQ] = ACTIONS(40),
    [anon_sym_EQ_TILDE] = ACTIONS(40),
    [anon_sym_BANG_TILDE] = ACTIONS(40),
    [anon_sym_LT_EQ] = ACTIONS(40),
    [anon_sym_GT_EQ] = ACTIONS(40),
    [anon_sym_QMARK_QMARK] = ACTIONS(40),
    [anon_sym_AMP_AMP] = ACTIONS(40),
    [anon_sym_PIPE_PIPE] = ACTIONS(40),
    [anon_sym_LT] = ACTIONS(43),
    [anon_sym_GT] = ACTIONS(43),
    [anon_sym_PIPE] = ACTIONS(43),
    [anon_sym_BANG] = ACTIONS(43),
    [anon_sym_EQ] = ACTIONS(43),
    [sym_number] = ACTIONS(37),
    [sym_qualified_identifier] = ACTIONS(31),
    [sym_regex] = ACTIONS(37),
    [anon_sym_DQUOTE] = ACTIONS(46),
    [sym_triple_string] = ACTIONS(37),
    [sym__quote_body] = ACTIONS(49),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(52),
    [sym_tag_word] = ACTIONS(55),
  },
  [4] = {
    [ts_builtin_sym_end] = ACTIONS(58),
    [sym_identifier] = ACTIONS(60),
    [anon_sym_import] = ACTIONS(60),
    [anon_sym_export] = ACTIONS(60),
    [anon_sym_as] = ACTIONS(60),
    [anon_sym_config] = ACTIONS(60),
    [anon_sym_channel] = ACTIONS(60),
    [anon_sym_script] = ACTIONS(60),
    [anon_sym_def] = ACTIONS(60),
    [anon_sym_test] = ACTIONS(60),
    [anon_sym_use] = ACTIONS(60),
    [anon_sym_env] = ACTIONS(60),
    [anon_sym_type] = ACTIONS(60),
    [anon_sym_const] = ACTIONS(60),
    [anon_sym_prompt] = ACTIONS(60),
    [anon_sym_log] = ACTIONS(60),
    [anon_sym_logerr] = ACTIONS(60),
    [anon_sym_logwarn] = ACTIONS(60),
    [anon_sym_fail] = ACTIONS(60),
    [anon_sym_return] = ACTIONS(60),
    [anon_sym_send] = ACTIONS(60),
    [anon_sym_recover] = ACTIONS(60),
    [anon_sym_catch] = ACTIONS(60),
    [anon_sym_stdin] = ACTIONS(60),
    [anon_sym_if] = ACTIONS(60),
    [anon_sym_else] = ACTIONS(60),
    [anon_sym_for] = ACTIONS(60),
    [anon_sym_in] = ACTIONS(60),
    [anon_sym_match] = ACTIONS(60),
    [anon_sym_async] = ACTIONS(60),
    [anon_sym_returns] = ACTIONS(60),
    [anon_sym_not] = ACTIONS(60),
    [anon_sym_fold] = ACTIONS(60),
    [anon_sym_mock] = ACTIONS(60),
    [anon_sym_allow_failure] = ACTIONS(60),
    [anon_sym_expect_contain] = ACTIONS(60),
    [anon_sym_expect_not_contain] = ACTIONS(60),
    [anon_sym_expect_equal] = ACTIONS(60),
    [anon_sym_true] = ACTIONS(60),
    [anon_sym_false] = ACTIONS(60),
    [anon_sym_LBRACE] = ACTIONS(58),
    [anon_sym_RBRACE] = ACTIONS(58),
    [anon_sym_LPAREN] = ACTIONS(58),
    [anon_sym_RPAREN] = ACTIONS(58),
    [anon_sym_LBRACK] = ACTIONS(58),
    [anon_sym_RBRACK] = ACTIONS(58),
    [anon_sym_DOT] = ACTIONS(58),
    [anon_sym_COMMA] = ACTIONS(58),
    [anon_sym_COLON] = ACTIONS(58),
    [anon_sym_QMARK] = ACTIONS(60),
    [sym_comment] = ACTIONS(58),
    [anon_sym_DASH_GT] = ACTIONS(58),
    [anon_sym_EQ_GT] = ACTIONS(58),
    [anon_sym_EQ_EQ] = ACTIONS(58),
    [anon_sym_BANG_EQ] = ACTIONS(58),
    [anon_sym_EQ_TILDE] = ACTIONS(58),
    [anon_sym_BANG_TILDE] = ACTIONS(58),
    [anon_sym_LT_EQ] = ACTIONS(58),
    [anon_sym_GT_EQ] = ACTIONS(58),
    [anon_sym_QMARK_QMARK] = ACTIONS(58),
    [anon_sym_AMP_AMP] = ACTIONS(58),
    [anon_sym_PIPE_PIPE] = ACTIONS(58),
    [anon_sym_LT] = ACTIONS(60),
    [anon_sym_GT] = ACTIONS(60),
    [anon_sym_PIPE] = ACTIONS(60),
    [anon_sym_BANG] = ACTIONS(60),
    [anon_sym_EQ] = ACTIONS(60),
    [sym_number] = ACTIONS(58),
    [sym_qualified_identifier] = ACTIONS(60),
    [sym_regex] = ACTIONS(58),
    [anon_sym_DQUOTE] = ACTIONS(60),
    [sym_triple_string] = ACTIONS(58),
    [sym__quote_body] = ACTIONS(60),
    [sym__quote_body_immediate] = ACTIONS(62),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(60),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE2] = ACTIONS(64),
    [sym_tag_word] = ACTIONS(58),
  },
  [5] = {
    [ts_builtin_sym_end] = ACTIONS(66),
    [sym_identifier] = ACTIONS(68),
    [anon_sym_import] = ACTIONS(68),
    [anon_sym_export] = ACTIONS(68),
    [anon_sym_as] = ACTIONS(68),
    [anon_sym_config] = ACTIONS(68),
    [anon_sym_channel] = ACTIONS(68),
    [anon_sym_script] = ACTIONS(68),
    [anon_sym_def] = ACTIONS(68),
    [anon_sym_test] = ACTIONS(68),
    [anon_sym_use] = ACTIONS(68),
    [anon_sym_env] = ACTIONS(68),
    [anon_sym_type] = ACTIONS(68),
    [anon_sym_const] = ACTIONS(68),
    [anon_sym_prompt] = ACTIONS(68),
    [anon_sym_log] = ACTIONS(68),
    [anon_sym_logerr] = ACTIONS(68),
    [anon_sym_logwarn] = ACTIONS(68),
    [anon_sym_fail] = ACTIONS(68),
    [anon_sym_return] = ACTIONS(68),
    [anon_sym_send] = ACTIONS(68),
    [anon_sym_recover] = ACTIONS(68),
    [anon_sym_catch] = ACTIONS(68),
    [anon_sym_stdin] = ACTIONS(68),
    [anon_sym_if] = ACTIONS(68),
    [anon_sym_else] = ACTIONS(68),
    [anon_sym_for] = ACTIONS(68),
    [anon_sym_in] = ACTIONS(68),
    [anon_sym_match] = ACTIONS(68),
    [anon_sym_async] = ACTIONS(68),
    [anon_sym_returns] = ACTIONS(68),
    [anon_sym_not] = ACTIONS(68),
    [anon_sym_fold] = ACTIONS(68),
    [anon_sym_mock] = ACTIONS(68),
    [anon_sym_allow_failure] = ACTIONS(68),
    [anon_sym_expect_contain] = ACTIONS(68),
    [anon_sym_expect_not_contain] = ACTIONS(68),
    [anon_sym_expect_equal] = ACTIONS(68),
    [anon_sym_true] = ACTIONS(68),
    [anon_sym_false] = ACTIONS(68),
    [anon_sym_LBRACE] = ACTIONS(66),
    [anon_sym_RBRACE] = ACTIONS(66),
    [anon_sym_LPAREN] = ACTIONS(66),
    [anon_sym_RPAREN] = ACTIONS(66),
    [anon_sym_LBRACK] = ACTIONS(66),
    [anon_sym_RBRACK] = ACTIONS(66),
    [anon_sym_DOT] = ACTIONS(66),
    [anon_sym_COMMA] = ACTIONS(66),
    [anon_sym_COLON] = ACTIONS(66),
    [anon_sym_QMARK] = ACTIONS(68),
    [sym_comment] = ACTIONS(66),
    [anon_sym_DASH_GT] = ACTIONS(66),
    [anon_sym_EQ_GT] = ACTIONS(66),
    [anon_sym_EQ_EQ] = ACTIONS(66),
    [anon_sym_BANG_EQ] = ACTIONS(66),
    [anon_sym_EQ_TILDE] = ACTIONS(66),
    [anon_sym_BANG_TILDE] = ACTIONS(66),
    [anon_sym_LT_EQ] = ACTIONS(66),
    [anon_sym_GT_EQ] = ACTIONS(66),
    [anon_sym_QMARK_QMARK] = ACTIONS(66),
    [anon_sym_AMP_AMP] = ACTIONS(66),
    [anon_sym_PIPE_PIPE] = ACTIONS(66),
    [anon_sym_LT] = ACTIONS(68),
    [anon_sym_GT] = ACTIONS(68),
    [anon_sym_PIPE] = ACTIONS(68),
    [anon_sym_BANG] = ACTIONS(68),
    [anon_sym_EQ] = ACTIONS(68),
    [sym_number] = ACTIONS(66),
    [sym_qualified_identifier] = ACTIONS(68),
    [sym_regex] = ACTIONS(66),
    [anon_sym_DQUOTE] = ACTIONS(68),
    [sym_triple_string] = ACTIONS(66),
    [sym__quote_body] = ACTIONS(68),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(66),
    [sym_tag_word] = ACTIONS(66),
  },
  [6] = {
    [ts_builtin_sym_end] = ACTIONS(70),
    [sym_identifier] = ACTIONS(72),
    [anon_sym_import] = ACTIONS(72),
    [anon_sym_export] = ACTIONS(72),
    [anon_sym_as] = ACTIONS(72),
    [anon_sym_config] = ACTIONS(72),
    [anon_sym_channel] = ACTIONS(72),
    [anon_sym_script] = ACTIONS(72),
    [anon_sym_def] = ACTIONS(72),
    [anon_sym_test] = ACTIONS(72),
    [anon_sym_use] = ACTIONS(72),
    [anon_sym_env] = ACTIONS(72),
    [anon_sym_type] = ACTIONS(72),
    [anon_sym_const] = ACTIONS(72),
    [anon_sym_prompt] = ACTIONS(72),
    [anon_sym_log] = ACTIONS(72),
    [anon_sym_logerr] = ACTIONS(72),
    [anon_sym_logwarn] = ACTIONS(72),
    [anon_sym_fail] = ACTIONS(72),
    [anon_sym_return] = ACTIONS(72),
    [anon_sym_send] = ACTIONS(72),
    [anon_sym_recover] = ACTIONS(72),
    [anon_sym_catch] = ACTIONS(72),
    [anon_sym_stdin] = ACTIONS(72),
    [anon_sym_if] = ACTIONS(72),
    [anon_sym_else] = ACTIONS(72),
    [anon_sym_for] = ACTIONS(72),
    [anon_sym_in] = ACTIONS(72),
    [anon_sym_match] = ACTIONS(72),
    [anon_sym_async] = ACTIONS(72),
    [anon_sym_returns] = ACTIONS(72),
    [anon_sym_not] = ACTIONS(72),
    [anon_sym_fold] = ACTIONS(72),
    [anon_sym_mock] = ACTIONS(72),
    [anon_sym_allow_failure] = ACTIONS(72),
    [anon_sym_expect_contain] = ACTIONS(72),
    [anon_sym_expect_not_contain] = ACTIONS(72),
    [anon_sym_expect_equal] = ACTIONS(72),
    [anon_sym_true] = ACTIONS(72),
    [anon_sym_false] = ACTIONS(72),
    [anon_sym_LBRACE] = ACTIONS(70),
    [anon_sym_RBRACE] = ACTIONS(70),
    [anon_sym_LPAREN] = ACTIONS(70),
    [anon_sym_RPAREN] = ACTIONS(70),
    [anon_sym_LBRACK] = ACTIONS(70),
    [anon_sym_RBRACK] = ACTIONS(70),
    [anon_sym_DOT] = ACTIONS(70),
    [anon_sym_COMMA] = ACTIONS(70),
    [anon_sym_COLON] = ACTIONS(70),
    [anon_sym_QMARK] = ACTIONS(72),
    [sym_comment] = ACTIONS(70),
    [anon_sym_DASH_GT] = ACTIONS(70),
    [anon_sym_EQ_GT] = ACTIONS(70),
    [anon_sym_EQ_EQ] = ACTIONS(70),
    [anon_sym_BANG_EQ] = ACTIONS(70),
    [anon_sym_EQ_TILDE] = ACTIONS(70),
    [anon_sym_BANG_TILDE] = ACTIONS(70),
    [anon_sym_LT_EQ] = ACTIONS(70),
    [anon_sym_GT_EQ] = ACTIONS(70),
    [anon_sym_QMARK_QMARK] = ACTIONS(70),
    [anon_sym_AMP_AMP] = ACTIONS(70),
    [anon_sym_PIPE_PIPE] = ACTIONS(70),
    [anon_sym_LT] = ACTIONS(72),
    [anon_sym_GT] = ACTIONS(72),
    [anon_sym_PIPE] = ACTIONS(72),
    [anon_sym_BANG] = ACTIONS(72),
    [anon_sym_EQ] = ACTIONS(72),
    [sym_number] = ACTIONS(70),
    [sym_qualified_identifier] = ACTIONS(72),
    [sym_regex] = ACTIONS(70),
    [anon_sym_DQUOTE] = ACTIONS(72),
    [sym_triple_string] = ACTIONS(70),
    [sym__quote_body] = ACTIONS(72),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(70),
    [sym_tag_word] = ACTIONS(70),
  },
  [7] = {
    [ts_builtin_sym_end] = ACTIONS(74),
    [sym_identifier] = ACTIONS(76),
    [anon_sym_import] = ACTIONS(76),
    [anon_sym_export] = ACTIONS(76),
    [anon_sym_as] = ACTIONS(76),
    [anon_sym_config] = ACTIONS(76),
    [anon_sym_channel] = ACTIONS(76),
    [anon_sym_script] = ACTIONS(76),
    [anon_sym_def] = ACTIONS(76),
    [anon_sym_test] = ACTIONS(76),
    [anon_sym_use] = ACTIONS(76),
    [anon_sym_env] = ACTIONS(76),
    [anon_sym_type] = ACTIONS(76),
    [anon_sym_const] = ACTIONS(76),
    [anon_sym_prompt] = ACTIONS(76),
    [anon_sym_log] = ACTIONS(76),
    [anon_sym_logerr] = ACTIONS(76),
    [anon_sym_logwarn] = ACTIONS(76),
    [anon_sym_fail] = ACTIONS(76),
    [anon_sym_return] = ACTIONS(76),
    [anon_sym_send] = ACTIONS(76),
    [anon_sym_recover] = ACTIONS(76),
    [anon_sym_catch] = ACTIONS(76),
    [anon_sym_stdin] = ACTIONS(76),
    [anon_sym_if] = ACTIONS(76),
    [anon_sym_else] = ACTIONS(76),
    [anon_sym_for] = ACTIONS(76),
    [anon_sym_in] = ACTIONS(76),
    [anon_sym_match] = ACTIONS(76),
    [anon_sym_async] = ACTIONS(76),
    [anon_sym_returns] = ACTIONS(76),
    [anon_sym_not] = ACTIONS(76),
    [anon_sym_fold] = ACTIONS(76),
    [anon_sym_mock] = ACTIONS(76),
    [anon_sym_allow_failure] = ACTIONS(76),
    [anon_sym_expect_contain] = ACTIONS(76),
    [anon_sym_expect_not_contain] = ACTIONS(76),
    [anon_sym_expect_equal] = ACTIONS(76),
    [anon_sym_true] = ACTIONS(76),
    [anon_sym_false] = ACTIONS(76),
    [anon_sym_LBRACE] = ACTIONS(74),
    [anon_sym_RBRACE] = ACTIONS(74),
    [anon_sym_LPAREN] = ACTIONS(74),
    [anon_sym_RPAREN] = ACTIONS(74),
    [anon_sym_LBRACK] = ACTIONS(74),
    [anon_sym_RBRACK] = ACTIONS(74),
    [anon_sym_DOT] = ACTIONS(74),
    [anon_sym_COMMA] = ACTIONS(74),
    [anon_sym_COLON] = ACTIONS(74),
    [anon_sym_QMARK] = ACTIONS(76),
    [sym_comment] = ACTIONS(74),
    [anon_sym_DASH_GT] = ACTIONS(74),
    [anon_sym_EQ_GT] = ACTIONS(74),
    [anon_sym_EQ_EQ] = ACTIONS(74),
    [anon_sym_BANG_EQ] = ACTIONS(74),
    [anon_sym_EQ_TILDE] = ACTIONS(74),
    [anon_sym_BANG_TILDE] = ACTIONS(74),
    [anon_sym_LT_EQ] = ACTIONS(74),
    [anon_sym_GT_EQ] = ACTIONS(74),
    [anon_sym_QMARK_QMARK] = ACTIONS(74),
    [anon_sym_AMP_AMP] = ACTIONS(74),
    [anon_sym_PIPE_PIPE] = ACTIONS(74),
    [anon_sym_LT] = ACTIONS(76),
    [anon_sym_GT] = ACTIONS(76),
    [anon_sym_PIPE] = ACTIONS(76),
    [anon_sym_BANG] = ACTIONS(76),
    [anon_sym_EQ] = ACTIONS(76),
    [sym_number] = ACTIONS(74),
    [sym_qualified_identifier] = ACTIONS(76),
    [sym_regex] = ACTIONS(74),
    [anon_sym_DQUOTE] = ACTIONS(76),
    [sym_triple_string] = ACTIONS(74),
    [sym__quote_body] = ACTIONS(76),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(74),
    [sym_tag_word] = ACTIONS(74),
  },
  [8] = {
    [ts_builtin_sym_end] = ACTIONS(78),
    [sym_identifier] = ACTIONS(80),
    [anon_sym_import] = ACTIONS(80),
    [anon_sym_export] = ACTIONS(80),
    [anon_sym_as] = ACTIONS(80),
    [anon_sym_config] = ACTIONS(80),
    [anon_sym_channel] = ACTIONS(80),
    [anon_sym_script] = ACTIONS(80),
    [anon_sym_def] = ACTIONS(80),
    [anon_sym_test] = ACTIONS(80),
    [anon_sym_use] = ACTIONS(80),
    [anon_sym_env] = ACTIONS(80),
    [anon_sym_type] = ACTIONS(80),
    [anon_sym_const] = ACTIONS(80),
    [anon_sym_prompt] = ACTIONS(80),
    [anon_sym_log] = ACTIONS(80),
    [anon_sym_logerr] = ACTIONS(80),
    [anon_sym_logwarn] = ACTIONS(80),
    [anon_sym_fail] = ACTIONS(80),
    [anon_sym_return] = ACTIONS(80),
    [anon_sym_send] = ACTIONS(80),
    [anon_sym_recover] = ACTIONS(80),
    [anon_sym_catch] = ACTIONS(80),
    [anon_sym_stdin] = ACTIONS(80),
    [anon_sym_if] = ACTIONS(80),
    [anon_sym_else] = ACTIONS(80),
    [anon_sym_for] = ACTIONS(80),
    [anon_sym_in] = ACTIONS(80),
    [anon_sym_match] = ACTIONS(80),
    [anon_sym_async] = ACTIONS(80),
    [anon_sym_returns] = ACTIONS(80),
    [anon_sym_not] = ACTIONS(80),
    [anon_sym_fold] = ACTIONS(80),
    [anon_sym_mock] = ACTIONS(80),
    [anon_sym_allow_failure] = ACTIONS(80),
    [anon_sym_expect_contain] = ACTIONS(80),
    [anon_sym_expect_not_contain] = ACTIONS(80),
    [anon_sym_expect_equal] = ACTIONS(80),
    [anon_sym_true] = ACTIONS(80),
    [anon_sym_false] = ACTIONS(80),
    [anon_sym_LBRACE] = ACTIONS(78),
    [anon_sym_RBRACE] = ACTIONS(78),
    [anon_sym_LPAREN] = ACTIONS(78),
    [anon_sym_RPAREN] = ACTIONS(78),
    [anon_sym_LBRACK] = ACTIONS(78),
    [anon_sym_RBRACK] = ACTIONS(78),
    [anon_sym_DOT] = ACTIONS(78),
    [anon_sym_COMMA] = ACTIONS(78),
    [anon_sym_COLON] = ACTIONS(78),
    [anon_sym_QMARK] = ACTIONS(80),
    [sym_comment] = ACTIONS(78),
    [anon_sym_DASH_GT] = ACTIONS(78),
    [anon_sym_EQ_GT] = ACTIONS(78),
    [anon_sym_EQ_EQ] = ACTIONS(78),
    [anon_sym_BANG_EQ] = ACTIONS(78),
    [anon_sym_EQ_TILDE] = ACTIONS(78),
    [anon_sym_BANG_TILDE] = ACTIONS(78),
    [anon_sym_LT_EQ] = ACTIONS(78),
    [anon_sym_GT_EQ] = ACTIONS(78),
    [anon_sym_QMARK_QMARK] = ACTIONS(78),
    [anon_sym_AMP_AMP] = ACTIONS(78),
    [anon_sym_PIPE_PIPE] = ACTIONS(78),
    [anon_sym_LT] = ACTIONS(80),
    [anon_sym_GT] = ACTIONS(80),
    [anon_sym_PIPE] = ACTIONS(80),
    [anon_sym_BANG] = ACTIONS(80),
    [anon_sym_EQ] = ACTIONS(80),
    [sym_number] = ACTIONS(78),
    [sym_qualified_identifier] = ACTIONS(80),
    [sym_regex] = ACTIONS(78),
    [anon_sym_DQUOTE] = ACTIONS(80),
    [sym_triple_string] = ACTIONS(78),
    [sym__quote_body] = ACTIONS(80),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(78),
    [sym_tag_word] = ACTIONS(78),
  },
  [9] = {
    [ts_builtin_sym_end] = ACTIONS(82),
    [sym_identifier] = ACTIONS(84),
    [anon_sym_import] = ACTIONS(84),
    [anon_sym_export] = ACTIONS(84),
    [anon_sym_as] = ACTIONS(84),
    [anon_sym_config] = ACTIONS(84),
    [anon_sym_channel] = ACTIONS(84),
    [anon_sym_script] = ACTIONS(84),
    [anon_sym_def] = ACTIONS(84),
    [anon_sym_test] = ACTIONS(84),
    [anon_sym_use] = ACTIONS(84),
    [anon_sym_env] = ACTIONS(84),
    [anon_sym_type] = ACTIONS(84),
    [anon_sym_const] = ACTIONS(84),
    [anon_sym_prompt] = ACTIONS(84),
    [anon_sym_log] = ACTIONS(84),
    [anon_sym_logerr] = ACTIONS(84),
    [anon_sym_logwarn] = ACTIONS(84),
    [anon_sym_fail] = ACTIONS(84),
    [anon_sym_return] = ACTIONS(84),
    [anon_sym_send] = ACTIONS(84),
    [anon_sym_recover] = ACTIONS(84),
    [anon_sym_catch] = ACTIONS(84),
    [anon_sym_stdin] = ACTIONS(84),
    [anon_sym_if] = ACTIONS(84),
    [anon_sym_else] = ACTIONS(84),
    [anon_sym_for] = ACTIONS(84),
    [anon_sym_in] = ACTIONS(84),
    [anon_sym_match] = ACTIONS(84),
    [anon_sym_async] = ACTIONS(84),
    [anon_sym_returns] = ACTIONS(84),
    [anon_sym_not] = ACTIONS(84),
    [anon_sym_fold] = ACTIONS(84),
    [anon_sym_mock] = ACTIONS(84),
    [anon_sym_allow_failure] = ACTIONS(84),
    [anon_sym_expect_contain] = ACTIONS(84),
    [anon_sym_expect_not_contain] = ACTIONS(84),
    [anon_sym_expect_equal] = ACTIONS(84),
    [anon_sym_true] = ACTIONS(84),
    [anon_sym_false] = ACTIONS(84),
    [anon_sym_LBRACE] = ACTIONS(82),
    [anon_sym_RBRACE] = ACTIONS(82),
    [anon_sym_LPAREN] = ACTIONS(82),
    [anon_sym_RPAREN] = ACTIONS(82),
    [anon_sym_LBRACK] = ACTIONS(82),
    [anon_sym_RBRACK] = ACTIONS(82),
    [anon_sym_DOT] = ACTIONS(82),
    [anon_sym_COMMA] = ACTIONS(82),
    [anon_sym_COLON] = ACTIONS(82),
    [anon_sym_QMARK] = ACTIONS(84),
    [sym_comment] = ACTIONS(82),
    [anon_sym_DASH_GT] = ACTIONS(82),
    [anon_sym_EQ_GT] = ACTIONS(82),
    [anon_sym_EQ_EQ] = ACTIONS(82),
    [anon_sym_BANG_EQ] = ACTIONS(82),
    [anon_sym_EQ_TILDE] = ACTIONS(82),
    [anon_sym_BANG_TILDE] = ACTIONS(82),
    [anon_sym_LT_EQ] = ACTIONS(82),
    [anon_sym_GT_EQ] = ACTIONS(82),
    [anon_sym_QMARK_QMARK] = ACTIONS(82),
    [anon_sym_AMP_AMP] = ACTIONS(82),
    [anon_sym_PIPE_PIPE] = ACTIONS(82),
    [anon_sym_LT] = ACTIONS(84),
    [anon_sym_GT] = ACTIONS(84),
    [anon_sym_PIPE] = ACTIONS(84),
    [anon_sym_BANG] = ACTIONS(84),
    [anon_sym_EQ] = ACTIONS(84),
    [sym_number] = ACTIONS(82),
    [sym_qualified_identifier] = ACTIONS(84),
    [sym_regex] = ACTIONS(82),
    [anon_sym_DQUOTE] = ACTIONS(84),
    [sym_triple_string] = ACTIONS(82),
    [sym__quote_body] = ACTIONS(84),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(82),
    [sym_tag_word] = ACTIONS(82),
  },
  [10] = {
    [ts_builtin_sym_end] = ACTIONS(86),
    [sym_identifier] = ACTIONS(88),
    [anon_sym_import] = ACTIONS(88),
    [anon_sym_export] = ACTIONS(88),
    [anon_sym_as] = ACTIONS(88),
    [anon_sym_config] = ACTIONS(88),
    [anon_sym_channel] = ACTIONS(88),
    [anon_sym_script] = ACTIONS(88),
    [anon_sym_def] = ACTIONS(88),
    [anon_sym_test] = ACTIONS(88),
    [anon_sym_use] = ACTIONS(88),
    [anon_sym_env] = ACTIONS(88),
    [anon_sym_type] = ACTIONS(88),
    [anon_sym_const] = ACTIONS(88),
    [anon_sym_prompt] = ACTIONS(88),
    [anon_sym_log] = ACTIONS(88),
    [anon_sym_logerr] = ACTIONS(88),
    [anon_sym_logwarn] = ACTIONS(88),
    [anon_sym_fail] = ACTIONS(88),
    [anon_sym_return] = ACTIONS(88),
    [anon_sym_send] = ACTIONS(88),
    [anon_sym_recover] = ACTIONS(88),
    [anon_sym_catch] = ACTIONS(88),
    [anon_sym_stdin] = ACTIONS(88),
    [anon_sym_if] = ACTIONS(88),
    [anon_sym_else] = ACTIONS(88),
    [anon_sym_for] = ACTIONS(88),
    [anon_sym_in] = ACTIONS(88),
    [anon_sym_match] = ACTIONS(88),
    [anon_sym_async] = ACTIONS(88),
    [anon_sym_returns] = ACTIONS(88),
    [anon_sym_not] = ACTIONS(88),
    [anon_sym_fold] = ACTIONS(88),
    [anon_sym_mock] = ACTIONS(88),
    [anon_sym_allow_failure] = ACTIONS(88),
    [anon_sym_expect_contain] = ACTIONS(88),
    [anon_sym_expect_not_contain] = ACTIONS(88),
    [anon_sym_expect_equal] = ACTIONS(88),
    [anon_sym_true] = ACTIONS(88),
    [anon_sym_false] = ACTIONS(88),
    [anon_sym_LBRACE] = ACTIONS(86),
    [anon_sym_RBRACE] = ACTIONS(86),
    [anon_sym_LPAREN] = ACTIONS(86),
    [anon_sym_RPAREN] = ACTIONS(86),
    [anon_sym_LBRACK] = ACTIONS(86),
    [anon_sym_RBRACK] = ACTIONS(86),
    [anon_sym_DOT] = ACTIONS(86),
    [anon_sym_COMMA] = ACTIONS(86),
    [anon_sym_COLON] = ACTIONS(86),
    [anon_sym_QMARK] = ACTIONS(88),
    [sym_comment] = ACTIONS(86),
    [anon_sym_DASH_GT] = ACTIONS(86),
    [anon_sym_EQ_GT] = ACTIONS(86),
    [anon_sym_EQ_EQ] = ACTIONS(86),
    [anon_sym_BANG_EQ] = ACTIONS(86),
    [anon_sym_EQ_TILDE] = ACTIONS(86),
    [anon_sym_BANG_TILDE] = ACTIONS(86),
    [anon_sym_LT_EQ] = ACTIONS(86),
    [anon_sym_GT_EQ] = ACTIONS(86),
    [anon_sym_QMARK_QMARK] = ACTIONS(86),
    [anon_sym_AMP_AMP] = ACTIONS(86),
    [anon_sym_PIPE_PIPE] = ACTIONS(86),
    [anon_sym_LT] = ACTIONS(88),
    [anon_sym_GT] = ACTIONS(88),
    [anon_sym_PIPE] = ACTIONS(88),
    [anon_sym_BANG] = ACTIONS(88),
    [anon_sym_EQ] = ACTIONS(88),
    [sym_number] = ACTIONS(86),
    [sym_qualified_identifier] = ACTIONS(88),
    [sym_regex] = ACTIONS(86),
    [anon_sym_DQUOTE] = ACTIONS(88),
    [sym_triple_string] = ACTIONS(86),
    [sym__quote_body] = ACTIONS(88),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(86),
    [sym_tag_word] = ACTIONS(86),
  },
  [11] = {
    [ts_builtin_sym_end] = ACTIONS(90),
    [sym_identifier] = ACTIONS(92),
    [anon_sym_import] = ACTIONS(92),
    [anon_sym_export] = ACTIONS(92),
    [anon_sym_as] = ACTIONS(92),
    [anon_sym_config] = ACTIONS(92),
    [anon_sym_channel] = ACTIONS(92),
    [anon_sym_script] = ACTIONS(92),
    [anon_sym_def] = ACTIONS(92),
    [anon_sym_test] = ACTIONS(92),
    [anon_sym_use] = ACTIONS(92),
    [anon_sym_env] = ACTIONS(92),
    [anon_sym_type] = ACTIONS(92),
    [anon_sym_const] = ACTIONS(92),
    [anon_sym_prompt] = ACTIONS(92),
    [anon_sym_log] = ACTIONS(92),
    [anon_sym_logerr] = ACTIONS(92),
    [anon_sym_logwarn] = ACTIONS(92),
    [anon_sym_fail] = ACTIONS(92),
    [anon_sym_return] = ACTIONS(92),
    [anon_sym_send] = ACTIONS(92),
    [anon_sym_recover] = ACTIONS(92),
    [anon_sym_catch] = ACTIONS(92),
    [anon_sym_stdin] = ACTIONS(92),
    [anon_sym_if] = ACTIONS(92),
    [anon_sym_else] = ACTIONS(92),
    [anon_sym_for] = ACTIONS(92),
    [anon_sym_in] = ACTIONS(92),
    [anon_sym_match] = ACTIONS(92),
    [anon_sym_async] = ACTIONS(92),
    [anon_sym_returns] = ACTIONS(92),
    [anon_sym_not] = ACTIONS(92),
    [anon_sym_fold] = ACTIONS(92),
    [anon_sym_mock] = ACTIONS(92),
    [anon_sym_allow_failure] = ACTIONS(92),
    [anon_sym_expect_contain] = ACTIONS(92),
    [anon_sym_expect_not_contain] = ACTIONS(92),
    [anon_sym_expect_equal] = ACTIONS(92),
    [anon_sym_true] = ACTIONS(92),
    [anon_sym_false] = ACTIONS(92),
    [anon_sym_LBRACE] = ACTIONS(90),
    [anon_sym_RBRACE] = ACTIONS(90),
    [anon_sym_LPAREN] = ACTIONS(90),
    [anon_sym_RPAREN] = ACTIONS(90),
    [anon_sym_LBRACK] = ACTIONS(90),
    [anon_sym_RBRACK] = ACTIONS(90),
    [anon_sym_DOT] = ACTIONS(90),
    [anon_sym_COMMA] = ACTIONS(90),
    [anon_sym_COLON] = ACTIONS(90),
    [anon_sym_QMARK] = ACTIONS(92),
    [sym_comment] = ACTIONS(90),
    [anon_sym_DASH_GT] = ACTIONS(90),
    [anon_sym_EQ_GT] = ACTIONS(90),
    [anon_sym_EQ_EQ] = ACTIONS(90),
    [anon_sym_BANG_EQ] = ACTIONS(90),
    [anon_sym_EQ_TILDE] = ACTIONS(90),
    [anon_sym_BANG_TILDE] = ACTIONS(90),
    [anon_sym_LT_EQ] = ACTIONS(90),
    [anon_sym_GT_EQ] = ACTIONS(90),
    [anon_sym_QMARK_QMARK] = ACTIONS(90),
    [anon_sym_AMP_AMP] = ACTIONS(90),
    [anon_sym_PIPE_PIPE] = ACTIONS(90),
    [anon_sym_LT] = ACTIONS(92),
    [anon_sym_GT] = ACTIONS(92),
    [anon_sym_PIPE] = ACTIONS(92),
    [anon_sym_BANG] = ACTIONS(92),
    [anon_sym_EQ] = ACTIONS(92),
    [sym_number] = ACTIONS(90),
    [sym_qualified_identifier] = ACTIONS(92),
    [sym_regex] = ACTIONS(90),
    [anon_sym_DQUOTE] = ACTIONS(92),
    [sym_triple_string] = ACTIONS(90),
    [sym__quote_body] = ACTIONS(92),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(90),
    [sym_tag_word] = ACTIONS(90),
  },
  [12] = {
    [ts_builtin_sym_end] = ACTIONS(94),
    [sym_identifier] = ACTIONS(96),
    [anon_sym_import] = ACTIONS(96),
    [anon_sym_export] = ACTIONS(96),
    [anon_sym_as] = ACTIONS(96),
    [anon_sym_config] = ACTIONS(96),
    [anon_sym_channel] = ACTIONS(96),
    [anon_sym_script] = ACTIONS(96),
    [anon_sym_def] = ACTIONS(96),
    [anon_sym_test] = ACTIONS(96),
    [anon_sym_use] = ACTIONS(96),
    [anon_sym_env] = ACTIONS(96),
    [anon_sym_type] = ACTIONS(96),
    [anon_sym_const] = ACTIONS(96),
    [anon_sym_prompt] = ACTIONS(96),
    [anon_sym_log] = ACTIONS(96),
    [anon_sym_logerr] = ACTIONS(96),
    [anon_sym_logwarn] = ACTIONS(96),
    [anon_sym_fail] = ACTIONS(96),
    [anon_sym_return] = ACTIONS(96),
    [anon_sym_send] = ACTIONS(96),
    [anon_sym_recover] = ACTIONS(96),
    [anon_sym_catch] = ACTIONS(96),
    [anon_sym_stdin] = ACTIONS(96),
    [anon_sym_if] = ACTIONS(96),
    [anon_sym_else] = ACTIONS(96),
    [anon_sym_for] = ACTIONS(96),
    [anon_sym_in] = ACTIONS(96),
    [anon_sym_match] = ACTIONS(96),
    [anon_sym_async] = ACTIONS(96),
    [anon_sym_returns] = ACTIONS(96),
    [anon_sym_not] = ACTIONS(96),
    [anon_sym_fold] = ACTIONS(96),
    [anon_sym_mock] = ACTIONS(96),
    [anon_sym_allow_failure] = ACTIONS(96),
    [anon_sym_expect_contain] = ACTIONS(96),
    [anon_sym_expect_not_contain] = ACTIONS(96),
    [anon_sym_expect_equal] = ACTIONS(96),
    [anon_sym_true] = ACTIONS(96),
    [anon_sym_false] = ACTIONS(96),
    [anon_sym_LBRACE] = ACTIONS(94),
    [anon_sym_RBRACE] = ACTIONS(94),
    [anon_sym_LPAREN] = ACTIONS(94),
    [anon_sym_RPAREN] = ACTIONS(94),
    [anon_sym_LBRACK] = ACTIONS(94),
    [anon_sym_RBRACK] = ACTIONS(94),
    [anon_sym_DOT] = ACTIONS(94),
    [anon_sym_COMMA] = ACTIONS(94),
    [anon_sym_COLON] = ACTIONS(94),
    [anon_sym_QMARK] = ACTIONS(96),
    [sym_comment] = ACTIONS(94),
    [anon_sym_DASH_GT] = ACTIONS(94),
    [anon_sym_EQ_GT] = ACTIONS(94),
    [anon_sym_EQ_EQ] = ACTIONS(94),
    [anon_sym_BANG_EQ] = ACTIONS(94),
    [anon_sym_EQ_TILDE] = ACTIONS(94),
    [anon_sym_BANG_TILDE] = ACTIONS(94),
    [anon_sym_LT_EQ] = ACTIONS(94),
    [anon_sym_GT_EQ] = ACTIONS(94),
    [anon_sym_QMARK_QMARK] = ACTIONS(94),
    [anon_sym_AMP_AMP] = ACTIONS(94),
    [anon_sym_PIPE_PIPE] = ACTIONS(94),
    [anon_sym_LT] = ACTIONS(96),
    [anon_sym_GT] = ACTIONS(96),
    [anon_sym_PIPE] = ACTIONS(96),
    [anon_sym_BANG] = ACTIONS(96),
    [anon_sym_EQ] = ACTIONS(96),
    [sym_number] = ACTIONS(94),
    [sym_qualified_identifier] = ACTIONS(96),
    [sym_regex] = ACTIONS(94),
    [anon_sym_DQUOTE] = ACTIONS(96),
    [sym_triple_string] = ACTIONS(94),
    [sym__quote_body] = ACTIONS(96),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(94),
    [sym_tag_word] = ACTIONS(94),
  },
  [13] = {
    [ts_builtin_sym_end] = ACTIONS(98),
    [sym_identifier] = ACTIONS(100),
    [anon_sym_import] = ACTIONS(100),
    [anon_sym_export] = ACTIONS(100),
    [anon_sym_as] = ACTIONS(100),
    [anon_sym_config] = ACTIONS(100),
    [anon_sym_channel] = ACTIONS(100),
    [anon_sym_script] = ACTIONS(100),
    [anon_sym_def] = ACTIONS(100),
    [anon_sym_test] = ACTIONS(100),
    [anon_sym_use] = ACTIONS(100),
    [anon_sym_env] = ACTIONS(100),
    [anon_sym_type] = ACTIONS(100),
    [anon_sym_const] = ACTIONS(100),
    [anon_sym_prompt] = ACTIONS(100),
    [anon_sym_log] = ACTIONS(100),
    [anon_sym_logerr] = ACTIONS(100),
    [anon_sym_logwarn] = ACTIONS(100),
    [anon_sym_fail] = ACTIONS(100),
    [anon_sym_return] = ACTIONS(100),
    [anon_sym_send] = ACTIONS(100),
    [anon_sym_recover] = ACTIONS(100),
    [anon_sym_catch] = ACTIONS(100),
    [anon_sym_stdin] = ACTIONS(100),
    [anon_sym_if] = ACTIONS(100),
    [anon_sym_else] = ACTIONS(100),
    [anon_sym_for] = ACTIONS(100),
    [anon_sym_in] = ACTIONS(100),
    [anon_sym_match] = ACTIONS(100),
    [anon_sym_async] = ACTIONS(100),
    [anon_sym_returns] = ACTIONS(100),
    [anon_sym_not] = ACTIONS(100),
    [anon_sym_fold] = ACTIONS(100),
    [anon_sym_mock] = ACTIONS(100),
    [anon_sym_allow_failure] = ACTIONS(100),
    [anon_sym_expect_contain] = ACTIONS(100),
    [anon_sym_expect_not_contain] = ACTIONS(100),
    [anon_sym_expect_equal] = ACTIONS(100),
    [anon_sym_true] = ACTIONS(100),
    [anon_sym_false] = ACTIONS(100),
    [anon_sym_LBRACE] = ACTIONS(98),
    [anon_sym_RBRACE] = ACTIONS(98),
    [anon_sym_LPAREN] = ACTIONS(98),
    [anon_sym_RPAREN] = ACTIONS(98),
    [anon_sym_LBRACK] = ACTIONS(98),
    [anon_sym_RBRACK] = ACTIONS(98),
    [anon_sym_DOT] = ACTIONS(98),
    [anon_sym_COMMA] = ACTIONS(98),
    [anon_sym_COLON] = ACTIONS(98),
    [anon_sym_QMARK] = ACTIONS(100),
    [sym_comment] = ACTIONS(98),
    [anon_sym_DASH_GT] = ACTIONS(98),
    [anon_sym_EQ_GT] = ACTIONS(98),
    [anon_sym_EQ_EQ] = ACTIONS(98),
    [anon_sym_BANG_EQ] = ACTIONS(98),
    [anon_sym_EQ_TILDE] = ACTIONS(98),
    [anon_sym_BANG_TILDE] = ACTIONS(98),
    [anon_sym_LT_EQ] = ACTIONS(98),
    [anon_sym_GT_EQ] = ACTIONS(98),
    [anon_sym_QMARK_QMARK] = ACTIONS(98),
    [anon_sym_AMP_AMP] = ACTIONS(98),
    [anon_sym_PIPE_PIPE] = ACTIONS(98),
    [anon_sym_LT] = ACTIONS(100),
    [anon_sym_GT] = ACTIONS(100),
    [anon_sym_PIPE] = ACTIONS(100),
    [anon_sym_BANG] = ACTIONS(100),
    [anon_sym_EQ] = ACTIONS(100),
    [sym_number] = ACTIONS(98),
    [sym_qualified_identifier] = ACTIONS(100),
    [sym_regex] = ACTIONS(98),
    [anon_sym_DQUOTE] = ACTIONS(100),
    [sym_triple_string] = ACTIONS(98),
    [sym__quote_body] = ACTIONS(100),
    [anon_sym_SQUOTE_SQUOTE_SQUOTE] = ACTIONS(98),
    [sym_tag_word] = ACTIONS(98),
  },
};

static const uint16_t ts_small_parse_table[] = {
  [0] = 4,
    ACTIONS(102), 1,
      anon_sym_DQUOTE2,
    ACTIONS(104), 1,
      sym_grant_interpolation,
    ACTIONS(106), 1,
      sym__string_piece,
    STATE(15), 1,
      aux_sym_string_repeat1,
  [13] = 4,
    ACTIONS(108), 1,
      anon_sym_DQUOTE2,
    ACTIONS(110), 1,
      sym_grant_interpolation,
    ACTIONS(112), 1,
      sym__string_piece,
    STATE(16), 1,
      aux_sym_string_repeat1,
  [26] = 4,
    ACTIONS(114), 1,
      anon_sym_DQUOTE2,
    ACTIONS(116), 1,
      sym_grant_interpolation,
    ACTIONS(119), 1,
      sym__string_piece,
    STATE(16), 1,
      aux_sym_string_repeat1,
  [39] = 2,
    ACTIONS(122), 1,
      anon_sym_SQUOTE_SQUOTE_SQUOTE,
    ACTIONS(124), 1,
      sym_fence_content,
  [46] = 2,
    ACTIONS(62), 1,
      sym__quote_body_immediate,
    ACTIONS(64), 1,
      anon_sym_SQUOTE_SQUOTE_SQUOTE2,
  [53] = 2,
    ACTIONS(126), 1,
      sym__quote_body_immediate,
    ACTIONS(128), 1,
      anon_sym_SQUOTE_SQUOTE_SQUOTE2,
  [60] = 2,
    ACTIONS(130), 1,
      anon_sym_SQUOTE_SQUOTE_SQUOTE,
    ACTIONS(132), 1,
      sym_fence_content,
  [67] = 1,
    ACTIONS(134), 1,
      ts_builtin_sym_end,
  [71] = 1,
    ACTIONS(136), 1,
      anon_sym_SQUOTE_SQUOTE_SQUOTE,
  [75] = 1,
    ACTIONS(138), 1,
      anon_sym_SQUOTE_SQUOTE_SQUOTE,
};

static const uint32_t ts_small_parse_table_map[] = {
  [SMALL_STATE(14)] = 0,
  [SMALL_STATE(15)] = 13,
  [SMALL_STATE(16)] = 26,
  [SMALL_STATE(17)] = 39,
  [SMALL_STATE(18)] = 46,
  [SMALL_STATE(19)] = 53,
  [SMALL_STATE(20)] = 60,
  [SMALL_STATE(21)] = 67,
  [SMALL_STATE(22)] = 71,
  [SMALL_STATE(23)] = 75,
};

static const TSParseActionEntry ts_parse_actions[] = {
  [0] = {.entry = {.count = 0, .reusable = false}},
  [1] = {.entry = {.count = 1, .reusable = false}}, RECOVER(),
  [3] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_source_file, 0, 0, 0),
  [5] = {.entry = {.count = 1, .reusable = false}}, SHIFT(4),
  [7] = {.entry = {.count = 1, .reusable = false}}, SHIFT(2),
  [9] = {.entry = {.count = 1, .reusable = true}}, SHIFT(2),
  [11] = {.entry = {.count = 1, .reusable = true}}, SHIFT(5),
  [13] = {.entry = {.count = 1, .reusable = false}}, SHIFT(5),
  [15] = {.entry = {.count = 1, .reusable = false}}, SHIFT(14),
  [17] = {.entry = {.count = 1, .reusable = false}}, SHIFT(6),
  [19] = {.entry = {.count = 1, .reusable = true}}, SHIFT(17),
  [21] = {.entry = {.count = 1, .reusable = true}}, SHIFT(18),
  [23] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_source_file, 1, 0, 0),
  [25] = {.entry = {.count = 1, .reusable = false}}, SHIFT(3),
  [27] = {.entry = {.count = 1, .reusable = true}}, SHIFT(3),
  [29] = {.entry = {.count = 1, .reusable = true}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0),
  [31] = {.entry = {.count = 2, .reusable = false}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0), SHIFT_REPEAT(4),
  [34] = {.entry = {.count = 2, .reusable = false}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0), SHIFT_REPEAT(3),
  [37] = {.entry = {.count = 2, .reusable = true}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0), SHIFT_REPEAT(3),
  [40] = {.entry = {.count = 2, .reusable = true}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0), SHIFT_REPEAT(5),
  [43] = {.entry = {.count = 2, .reusable = false}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0), SHIFT_REPEAT(5),
  [46] = {.entry = {.count = 2, .reusable = false}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0), SHIFT_REPEAT(14),
  [49] = {.entry = {.count = 2, .reusable = false}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0), SHIFT_REPEAT(6),
  [52] = {.entry = {.count = 2, .reusable = true}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0), SHIFT_REPEAT(17),
  [55] = {.entry = {.count = 2, .reusable = true}}, REDUCE(aux_sym_source_file_repeat1, 2, 0, 0), SHIFT_REPEAT(18),
  [58] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym__token, 1, 0, 0),
  [60] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym__token, 1, 0, 0),
  [62] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym__script_tag, 1, 0, 1),
  [64] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym__script_tag, 1, 0, 1),
  [66] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_operator, 1, 0, 0),
  [68] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym_operator, 1, 0, 0),
  [70] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_quote_script, 1, 0, 0),
  [72] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym_quote_script, 1, 0, 0),
  [74] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_string, 2, 0, 0),
  [76] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym_string, 2, 0, 0),
  [78] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_fenced_block, 2, 0, 0),
  [80] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym_fenced_block, 2, 0, 0),
  [82] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_quote_script, 2, 0, 2),
  [84] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym_quote_script, 2, 0, 2),
  [86] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_string, 3, 0, 0),
  [88] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym_string, 3, 0, 0),
  [90] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_fenced_block, 3, 0, 3),
  [92] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym_fenced_block, 3, 0, 3),
  [94] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_fenced_block, 3, 0, 2),
  [96] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym_fenced_block, 3, 0, 2),
  [98] = {.entry = {.count = 1, .reusable = true}}, REDUCE(sym_fenced_block, 4, 0, 4),
  [100] = {.entry = {.count = 1, .reusable = false}}, REDUCE(sym_fenced_block, 4, 0, 4),
  [102] = {.entry = {.count = 1, .reusable = true}}, SHIFT(7),
  [104] = {.entry = {.count = 1, .reusable = true}}, SHIFT(15),
  [106] = {.entry = {.count = 1, .reusable = false}}, SHIFT(15),
  [108] = {.entry = {.count = 1, .reusable = true}}, SHIFT(10),
  [110] = {.entry = {.count = 1, .reusable = true}}, SHIFT(16),
  [112] = {.entry = {.count = 1, .reusable = false}}, SHIFT(16),
  [114] = {.entry = {.count = 1, .reusable = true}}, REDUCE(aux_sym_string_repeat1, 2, 0, 0),
  [116] = {.entry = {.count = 2, .reusable = true}}, REDUCE(aux_sym_string_repeat1, 2, 0, 0), SHIFT_REPEAT(16),
  [119] = {.entry = {.count = 2, .reusable = false}}, REDUCE(aux_sym_string_repeat1, 2, 0, 0), SHIFT_REPEAT(16),
  [122] = {.entry = {.count = 1, .reusable = false}}, SHIFT(8),
  [124] = {.entry = {.count = 1, .reusable = true}}, SHIFT(22),
  [126] = {.entry = {.count = 1, .reusable = false}}, SHIFT(9),
  [128] = {.entry = {.count = 1, .reusable = true}}, SHIFT(20),
  [130] = {.entry = {.count = 1, .reusable = false}}, SHIFT(12),
  [132] = {.entry = {.count = 1, .reusable = true}}, SHIFT(23),
  [134] = {.entry = {.count = 1, .reusable = true}},  ACCEPT_INPUT(),
  [136] = {.entry = {.count = 1, .reusable = true}}, SHIFT(11),
  [138] = {.entry = {.count = 1, .reusable = true}}, SHIFT(13),
};

#ifdef __cplusplus
extern "C" {
#endif
#ifdef TREE_SITTER_HIDE_SYMBOLS
#define TS_PUBLIC
#elif defined(_WIN32)
#define TS_PUBLIC __declspec(dllexport)
#else
#define TS_PUBLIC __attribute__((visibility("default")))
#endif

TS_PUBLIC const TSLanguage *tree_sitter_jaiph(void) {
  static const TSLanguage language = {
    .version = LANGUAGE_VERSION,
    .symbol_count = SYMBOL_COUNT,
    .alias_count = ALIAS_COUNT,
    .token_count = TOKEN_COUNT,
    .external_token_count = EXTERNAL_TOKEN_COUNT,
    .state_count = STATE_COUNT,
    .large_state_count = LARGE_STATE_COUNT,
    .production_id_count = PRODUCTION_ID_COUNT,
    .field_count = FIELD_COUNT,
    .max_alias_sequence_length = MAX_ALIAS_SEQUENCE_LENGTH,
    .parse_table = &ts_parse_table[0][0],
    .small_parse_table = ts_small_parse_table,
    .small_parse_table_map = ts_small_parse_table_map,
    .parse_actions = ts_parse_actions,
    .symbol_names = ts_symbol_names,
    .field_names = ts_field_names,
    .field_map_slices = ts_field_map_slices,
    .field_map_entries = ts_field_map_entries,
    .symbol_metadata = ts_symbol_metadata,
    .public_symbol_map = ts_symbol_map,
    .alias_map = ts_non_terminal_alias_map,
    .alias_sequences = &ts_alias_sequences[0][0],
    .lex_modes = ts_lex_modes,
    .lex_fn = ts_lex,
    .keyword_lex_fn = ts_lex_keywords,
    .keyword_capture_token = sym_identifier,
    .primary_state_ids = ts_primary_state_ids,
  };
  return &language;
}
#ifdef __cplusplus
}
#endif
