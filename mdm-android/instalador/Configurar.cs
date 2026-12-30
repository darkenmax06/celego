// Programa de la tienda: instala las apps en el teléfono conectado por USB, activa el control de la empresa y lo enrola.
// Con argumentos trabaja sin ventana (soporte y pruebas): <código> [entregas] [serie]. El resultado queda en resultado.txt.
// Compila con el csc de Windows, que solo acepta C# 5.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

/// <summary>Something the person in front of the phone can act on.</summary>
class SetupException : Exception
{
    public SetupException(string message) : base(message) { }
}

class PhoneSetup
{
    const string Mdm = "com.celego.mdm";
    const string DeliveryApp = "com.celego.mensajeros";
    /// <summary>MediaTek phones, such as the moto e22i, use it to keep the SIM contacts in an account of their own.</summary>
    const string SimContacts = "com.mediatek.simprocessor";
    static readonly string Folder = AppDomain.CurrentDomain.BaseDirectory;

    readonly string onlySerial;
    string serial;

    public PhoneSetup(string onlySerial) { this.onlySerial = onlySerial; }

    public static string Adb(string arguments, int seconds)
    {
        var info = new ProcessStartInfo(Path.Combine(Folder, "adb", "adb.exe"), arguments)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
        };
        using (var process = Process.Start(info))
        {
            var text = new StringBuilder();
            DataReceivedEventHandler add = (s, e) => { if (e.Data != null) lock (text) text.AppendLine(e.Data); };
            process.OutputDataReceived += add;
            process.ErrorDataReceived += add;
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            if (!process.WaitForExit(seconds * 1000))
            {
                process.Kill();
                return "tiempo agotado";
            }
            // The last lines arrive after the exit. Not WaitForExit(): an adb server started here keeps the pipes open.
            System.Threading.Thread.Sleep(150);
            lock (text) return text.ToString().Trim();
        }
    }

    string Phone(string arguments, int seconds = 30) { return Adb("-s " + serial + " " + arguments, seconds); }

    /// <summary>Finds the connected phone; the answer says what to do when there is none.</summary>
    public string Find()
    {
        serial = null;
        var phones = Regex.Matches(Adb("devices", 30), @"^(\S+)\t(\w+)", RegexOptions.Multiline).Cast<Match>()
            .Where(m => onlySerial == null || m.Groups[1].Value == onlySerial).ToList();
        if (phones.Count == 0) return "Conecte el teléfono por USB y active la depuración USB.";
        if (phones.Count > 1) return "Hay varios teléfonos conectados. Deje solo uno.";
        var state = phones[0].Groups[2].Value;
        if (state == "unauthorized") return "Acepte el aviso \"¿Permitir depuración USB?\" en la pantalla del teléfono.";
        if (state != "device") return "El teléfono no responde. Desconecte el cable y vuelva a conectarlo.";
        serial = phones[0].Groups[1].Value;
        return "Teléfono conectado.";
    }

    string Owner()
    {
        var match = Regex.Match(Phone("shell dumpsys device_policy"), @"Device Owner:\s*admin=ComponentInfo\{([^/]+)/");
        return match.Success ? match.Groups[1].Value : null;
    }

    /// <summary>Android refuses while the phone has any account, even the SIM one that nobody added.</summary>
    string Activate()
    {
        const string command = "shell dpm set-device-owner " + Mdm + "/.AdminReceiver";
        var result = Phone(command, 60);
        var accounts = Accounts();
        if (Owner() == Mdm || accounts.Count == 0 || !accounts.All(type => type.EndsWith(".ontim"))) return result;
        Phone("shell pm disable-user --user 0 " + SimContacts);
        try
        {
            // Android takes a few seconds to stop counting its account.
            for (int i = 0; i < 6 && Owner() != Mdm; i++)
            {
                System.Threading.Thread.Sleep(2000);
                result = Phone(command, 60);
            }
        }
        finally { Phone("shell pm enable --user 0 " + SimContacts); }
        return result;
    }

    /// <summary>Types of the accounts on the phone. Only explains a refusal: brands add their own, and apps ask about accounts that do not exist.</summary>
    List<string> Accounts()
    {
        return Regex.Matches(Phone("shell dumpsys account"), @"^\s*Account \{name=.*, type=([\w.]+)\}", RegexOptions.Multiline).Cast<Match>()
            .Select(m => m.Groups[1].Value).Distinct().ToList();
    }

    void Install(string file, string options)
    {
        var result = Phone("install " + options + " \"" + Path.Combine(Folder, "apps", file) + "\"", 180);
        if (result.Contains("Success")) return;
        if (result.Contains("UPDATE_INCOMPATIBLE"))
            throw new SetupException("El teléfono tiene otra versión de la app, con otra firma. Restablézcalo de fábrica.");
        if (result.Contains("INSUFFICIENT_STORAGE")) throw new SetupException("El teléfono no tiene espacio suficiente.");
        throw new SetupException("No se pudo instalar la app.\n" + result);
    }

    string Send(string extras)
    {
        var result = Phone("shell am broadcast --receiver-foreground -n " + Mdm + "/.CommandReceiver --es cmd " + extras, 40);
        var match = Regex.Match(result, "data=\"(.*)\"", RegexOptions.Singleline);
        return match.Success ? match.Groups[1].Value : result;
    }

    /// <summary>Every step can be repeated, so a phone that failed halfway continues with another click.</summary>
    public void Run(string code, bool deliveries, Action<string> log)
    {
        code = code.Trim().ToLowerInvariant();
        var server = File.ReadAllText(Path.Combine(Folder, "servidor.txt")).Trim();
        // Both values travel inside a shell command on the phone.
        if (!Regex.IsMatch(code, @"\A[0-9a-f]{32}\z"))
            throw new SetupException("El código no está completo. Cópielo entero, tal como aparece en Celego.");
        if (!Regex.IsMatch(server, @"\Ahttps?://[A-Za-z0-9.:-]+\z"))
            throw new SetupException("La dirección en servidor.txt no es válida.");
        var state = Find();
        if (serial == null) throw new SetupException(state);

        log("Teléfono: " + Phone("shell getprop ro.product.manufacturer") + " " + Phone("shell getprop ro.product.model"));
        int sdk;
        if (!int.TryParse(Phone("shell getprop ro.build.version.sdk"), out sdk))
            throw new SetupException("El teléfono no responde. Desconecte el cable y vuelva a conectarlo.");
        if (sdk < 28) throw new SetupException("Este teléfono es muy antiguo. Hace falta Android 9 o superior.");

        var owner = Owner();
        if (owner != null && owner != Mdm)
            throw new SetupException("Otra empresa ya administra este teléfono (" + owner + "). Restablézcalo de fábrica.");
        if (owner != null && Send("status").Contains("enrolled=true"))
            throw new SetupException("Este teléfono ya está configurado.");

        if (deliveries)
        {
            log("Instalando la app de entregas...");
            Install("celego-entregas.apk", "-r -g");
            Phone("shell dumpsys deviceidle whitelist +" + DeliveryApp);
        }
        log("Instalando el control de la empresa...");
        Install("celego-mdm.apk", "-r -t");
        if (owner == null)
        {
            log("Activando el control de la empresa...");
            var result = Activate();
            if (Owner() != Mdm)
                throw new SetupException("Android no permitió activar el control. Restablezca el teléfono de fábrica, no agregue ninguna cuenta y repita.\n" +
                    string.Join(", ", Accounts()) + "\n" + string.Join("\n", result.Split('\n').Take(2)));
        }
        Phone("shell dumpsys deviceidle whitelist +" + Mdm);
        // Without it the app closes the whole notification panel on Android 12 or older.
        Phone("shell pm grant " + Mdm + " android.permission.WRITE_SECURE_SETTINGS");
        if (sdk < 33 && !Phone("shell dumpsys package " + Mdm).Contains("WRITE_SECURE_SETTINGS: granted=true"))
            log("Aviso: el teléfono no aceptó un permiso. Funcionará con la barra de notificaciones cerrada.");

        log("Conectando con Celego...");
        var answer = Send("enroll --es url " + server + " --es code " + code);
        if (answer.Contains("HTTP 403")) throw new SetupException("El código no es válido o ya venció. Pida uno nuevo a la oficina.");
        if (answer.Contains("error:"))
            throw new SetupException("El teléfono no pudo conectarse con Celego. Revise que tenga internet y repita.\n" + answer);
        // Enrolling turns USB debugging off, often before the answer arrives: the phone's screen has the last word.
        log("El teléfono recibió el código.");
    }
}

class MainForm : Form
{
    readonly PhoneSetup setup = new PhoneSetup(null);
    readonly Label state;
    readonly TextBox code, logBox;
    readonly CheckBox deliveries;
    readonly Button start;
    readonly Timer timer = new Timer { Interval = 2000 };
    bool busy, running;

    MainForm()
    {
        SuspendLayout();
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        Text = "Celego - Configurar teléfono";
        Font = new Font("Segoe UI", 10);
        ClientSize = new Size(560, 560);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;

        Place(new Label(), 15, 130, "Antes de empezar:\n" +
            "1. Restablezca el teléfono de fábrica y NO agregue ninguna cuenta.\n" +
            "2. Conéctelo a internet (Wi-Fi o SIM con datos).\n" +
            "3. En Ajustes > Acerca del teléfono, toque 7 veces \"Número de compilación\".\n" +
            "4. En Opciones de desarrollador, active \"Depuración USB\".\n" +
            "5. Conecte el cable y acepte el aviso en el teléfono.");
        state = Place(new Label(), 155, 45, "Buscando el teléfono...");
        state.Font = new Font(Font, FontStyle.Bold);
        Place(new Label(), 205, 22, "Código de enrolamiento (lo da la oficina):");
        code = Place(new TextBox(), 230, 28, "");
        deliveries = Place(new CheckBox(), 268, 26, "Este mensajero hace entregas (instala también esa app)");
        start = Place(new Button(), 304, 42, "Configurar teléfono");
        logBox = Place(new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical }, 360, 180, "");
        AcceptButton = start;
        ResumeLayout();

        start.Click += async (s, e) => await Configure();
        timer.Tick += async (s, e) => await Look();
        Shown += (s, e) => timer.Start();
        // Closing halfway would leave the phone half configured.
        FormClosing += (s, e) => { if (running) e.Cancel = true; };
    }

    T Place<T>(T control, int top, int height, string text) where T : Control
    {
        control.SetBounds(20, top, 520, height);
        control.Text = text;
        Controls.Add(control);
        return control;
    }

    async Task Look()
    {
        if (busy) return;
        busy = true;
        try { state.Text = await Task.Run(() => setup.Find()); }
        catch (Exception error) { state.Text = "Falta un archivo del programa: " + error.Message; }
        finally { busy = false; }
    }

    async Task Configure()
    {
        if (running) return;
        running = true;
        start.Enabled = code.Enabled = deliveries.Enabled = false;
        logBox.Clear();
        while (busy) await Task.Delay(50);
        busy = true;
        string problem = null;
        string text = code.Text;
        bool withDeliveries = deliveries.Checked;
        try
        {
            await Task.Run(() => setup.Run(text, withDeliveries, line => BeginInvoke((Action)(() => logBox.AppendText(line + "\r\n")))));
        }
        catch (Exception error) { problem = error.Message; }
        busy = running = false;
        start.Enabled = code.Enabled = deliveries.Enabled = true;
        if (problem != null)
        {
            logBox.AppendText("ERROR: " + problem.Replace("\n", "\r\n") + "\r\n");
            MessageBox.Show(this, problem, "No se pudo configurar", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        code.Clear();
        logBox.AppendText("Falta confirmar en la pantalla del teléfono.\r\n");
        MessageBox.Show(this, "Mire la pantalla del teléfono: debe decir que es propiedad de la empresa.\n\n" +
            "Póngale un PIN con el botón \"Configurar bloqueo de pantalla\" y ya puede desconectarlo.\n\n" +
            "Si no lo dice, avise a la oficina.", "Último paso", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length > 0) return RunWithoutWindow(args);
        Application.EnableVisualStyles();
        Application.Run(new MainForm());
        // Otherwise adb stays running and Windows does not let anyone move or delete the folder.
        try { PhoneSetup.Adb("kill-server", 10); } catch (Exception) { }
        return 0;
    }

    static int RunWithoutWindow(string[] args)
    {
        var lines = new List<string>();
        int result = 0;
        try { new PhoneSetup(args.Skip(1).FirstOrDefault(a => a != "entregas")).Run(args[0], args.Contains("entregas"), lines.Add); }
        catch (Exception error) { lines.Add("ERROR: " + error.Message); result = 1; }
        File.WriteAllLines(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "resultado.txt"), lines, Encoding.UTF8);
        return result;
    }
}
