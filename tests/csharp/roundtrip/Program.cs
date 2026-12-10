using System.Text.Json;
using Example.Api.Contracts.LinkRevision;

// What the generated types do on the wire: a union told by its tag, a union that is the variant a value fits, a union of an enum and a literal, and what they refuse.
var failures = new List<string>();
void Check(bool ok, string what)
{
    if (!ok)
    {
        failures.Add(what);
    }
}

var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
const string json = """{"method":{"kind":"card","last4":"4242"},"contact":{"email":"a@b.c"},"purpose":"three","rate":2}""";
var payment = JsonSerializer.Deserialize<Payment>(json, options)!;
Check(payment.Method is Method.Card { Value.Last4: "4242" }, "a card is told by its kind");
Check(payment.Contact is Contact.ByEmail { Value.Email: "a@b.c" }, "a contact is the variant its keys fit");
Check(payment.Purpose == Purpose.Three, "a purpose of the literal is one value of the enum");
Check(JsonSerializer.Serialize(payment, options) == json, "a payment is written as it was read: " + JsonSerializer.Serialize(payment, options));

foreach (var (bad, what) in new[]
{
    ("""{"method":{"kind":"cash"},"contact":{"email":"a"},"purpose":"one","rate":1}""", "a kind no variant has"),
    ("""{"method":{"kind":"bank","iban":"x"},"contact":{"email":"a","phone":"b"},"purpose":"one","rate":1}""", "a contact that is both"),
    ("""{"method":{"kind":"bank","iban":"x"},"contact":{"fax":"a"},"purpose":"one","rate":1}""", "a contact that is neither"),
    ("""{"method":{"kind":"bank","iban":"x"},"contact":{"email":"a"},"purpose":"four","rate":1}""", "a purpose that is not listed"),
    ("""{"method":{"kind":"bank","iban":"x"},"contact":{"email":"a"},"purpose":3,"rate":1}""", "a number for a purpose"),
})
{
    try
    {
        JsonSerializer.Deserialize<Payment>(bad, options);
        failures.Add("accepted " + what);
    }
    catch (JsonException)
    {
    }
}

// A response of the account is the Read class, a request the Create class.
Check(JsonSerializer.Serialize(new Account { Id = "1", Name = "n" }, options) == """{"id":"1","name":"n"}""", "an account is read as id and name");
Check(JsonSerializer.Serialize(new AccountCreate { Name = "n", Password = "p" }, options) == """{"password":"p","name":"n"}""", "an account is created with a password");

// Schemas a contract states as extensions: a one-of over types told by a mapping, an all-of, and objects written in place told by a constant.
const string settlementJson = """{"ip":"10.0.0.1","instrument":{"kind":"bank","iban":"x"},"account":{"password":"p","name":"n","state":"open","limit":3},"command":{"action":"close","reason":"r","until":null}}""";
var settlement = JsonSerializer.Deserialize<SettlementCreate>(settlementJson, options)!;
Check(settlement.Ip == "10.0.0.1", "two formats of text are text");
Check(settlement.Instrument is Instrument.Bank { Value.Iban: "x" }, "an instrument is told by its kind");
Check(settlement.Account is { Name: "n", State: AccountWithStateCreateState.Open, Limit: 3 }, "an all-of holds the properties of every part");
Check(settlement.Command is SettlementCommand.Close { Value.Reason: "r" }, "a command is told by its action");
Check(JsonSerializer.Serialize(settlement, options).Contains("\"action\":\"close\""), "a command is written with its action");
foreach (var bad in new[]
{
    """{"ip":"1","instrument":{"kind":"bank","iban":"x"},"account":{"name":"n","state":"open"},"command":{"action":"close"}}""",
    """{"ip":"1","instrument":{"kind":"bank","iban":"x"},"account":{"name":"n","state":"open"},"command":{"action":"pause","reason":"r"}}""",
    """{"ip":"1","instrument":{"kind":"bank","iban":"x"},"account":{"name":"n","state":"open"},"command":{"action":"reopen","extra":1}}""",
})
{
    try
    {
        JsonSerializer.Deserialize<SettlementCreate>(bad, options);
        failures.Add("accepted a command that does not fit: " + bad);
    }
    catch (JsonException)
    {
    }
}

if (failures.Count > 0)
{
    Console.Error.WriteLine(string.Join(Environment.NewLine, failures));
    return 1;
}

Console.WriteLine("roundtrip ok");
return 0;
